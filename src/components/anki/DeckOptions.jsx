import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import { loadDecksAndPresets } from '../../lib/anki/data.js'
import { DEFAULT_PRESET_CONFIG, withDefaults } from '../../lib/anki/defaults.js'
import { buildTree, subtreeIds } from '../../lib/anki/queue.js'
import { ankiDay } from '../../lib/anki/scheduler.js'

// ---------- etapas: "1m 10m 1h 1d" <-> minutos ----------

function stepsToText(steps) {
  return (steps || [])
    .map((m) => {
      if (m >= 1440 && m % 1440 === 0) return `${m / 1440}d`
      if (m >= 60 && m % 60 === 0) return `${m / 60}h`
      if (m < 1) return `${Math.round(m * 60)}s`
      return `${m}m`
    })
    .join(' ')
}

function parseSteps(text) {
  const out = []
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+(?:[.,]\d+)?)\s*([smhd]?)$/i.exec(part)
    if (!m) return null
    const n = Number(m[1].replace(',', '.'))
    const unit = (m[2] || 'm').toLowerCase()
    out.push(unit === 's' ? n / 60 : unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n)
  }
  return out
}

// ---------- definição das seções (textos como no Anki em português) ----------

const opt = (...labels) => labels.map((label, value) => ({ value, label }))

const SECTIONS = [
  {
    title: 'Novos cartões',
    fields: [
      { key: 'learn_steps', type: 'steps', label: 'Etapas de aprendizagem', help: 'Ex: 1m 10m. Vazio = o FSRS cuida das etapas.' },
      {
        key: 'new_card_insert_order',
        type: 'select',
        label: 'Ordem de inserção',
        help: 'Vale para os cartões adicionados daqui pra frente.',
        options: opt('Sequencial (cartões mais antigos primeiro)', 'Aleatório'),
      },
    ],
  },
  {
    title: 'Falhas',
    fields: [
      { key: 'relearn_steps', type: 'steps', label: 'Etapas de reaprendizagem', help: 'Ex: 10m. Usadas quando você erra uma revisão.' },
      { key: 'leech_threshold', type: 'number', min: 1, label: 'Limite sanguessuga', help: 'Quantos lapsos até o cartão virar sanguessuga.' },
      { key: 'leech_action', type: 'select', label: 'Ação sanguessuga', options: opt('Suspender cartão', 'Somente etiqueta') },
    ],
  },
  {
    title: 'Ordem de exibição',
    fields: [
      {
        key: 'new_card_gather_priority',
        type: 'select',
        label: 'Ordem de coleta de novos cartões',
        options: opt('Baralho', 'Posição crescente', 'Posição decrescente', 'Notas aleatórias', 'Cartões aleatórios', 'Baralho, depois notas aleatórias'),
      },
      {
        key: 'new_card_sort_order',
        type: 'select',
        label: 'Ordem de classificação de novos cartões',
        options: opt(
          'Tipo de cartão, depois ordem coletada',
          'Ordem coletada',
          'Tipo de cartão, depois aleatório',
          'Nota aleatória, depois tipo de cartão',
          'Aleatório'
        ),
      },
      { key: 'new_mix', type: 'select', label: 'Ordem novo/revisão', options: opt('Misturar com revisões', 'Mostrar depois das revisões', 'Mostrar antes das revisões') },
      {
        key: 'interday_learning_mix',
        type: 'select',
        label: 'Ordem de aprendizagem/revisão entre dias',
        options: opt('Misturar com revisões', 'Mostrar depois das revisões', 'Mostrar antes das revisões'),
      },
      {
        key: 'review_order',
        type: 'select',
        label: 'Ordem de classificação de revisão',
        options: opt(
          'Data de vencimento, depois aleatório',
          'Data de vencimento, depois baralho',
          'Baralho, depois data de vencimento',
          'Intervalos crescentes',
          'Intervalos decrescentes',
          'Mais difíceis primeiro',
          'Mais fáceis primeiro',
          'Recuperabilidade crescente',
          'Aleatório',
          'Ordem de adição',
          'Ordem de adição inversa',
          'Recuperabilidade decrescente',
          'Atraso relativo'
        ),
      },
    ],
  },
  {
    title: 'FSRS',
    fields: [
      {
        key: 'desired_retention',
        type: 'number',
        min: 0.7,
        max: 0.99,
        step: 0.01,
        label: 'Retenção desejada',
        help: 'Chance de lembrar na hora da revisão. Mais alta = revisões mais frequentes.',
      },
      {
        key: 'fsrs_params',
        type: 'params',
        label: 'Parâmetros do FSRS',
        help: 'Vazio usa os padrões do FSRS-6. Pode colar os parâmetros otimizados do Anki (17, 19 ou 21 números).',
      },
    ],
  },
  {
    title: 'Enterrar',
    fields: [
      { key: 'bury_new', type: 'toggle', label: 'Enterrar cartões novos irmãos' },
      { key: 'bury_reviews', type: 'toggle', label: 'Enterrar revisões irmãs' },
      { key: 'bury_interday_learning', type: 'toggle', label: 'Enterrar irmãos em aprendizagem entre dias' },
    ],
  },
  {
    title: 'Áudio',
    fields: [
      { key: 'disable_autoplay', type: 'toggle', label: 'Não tocar áudio automaticamente' },
      { key: 'skip_question_when_replaying_answer', type: 'toggle', label: 'Pular a pergunta ao repetir a resposta' },
    ],
  },
  {
    title: 'Temporizador',
    fields: [
      { key: 'cap_answer_time_to_secs', type: 'number', min: 1, label: 'Máximo de segundos por resposta', help: 'Tempo acima disso conta como esse máximo no histórico.' },
      { key: 'show_timer', type: 'toggle', label: 'Mostrar temporizador de resposta' },
      { key: 'stop_timer_on_answer', type: 'toggle', label: 'Parar o temporizador ao mostrar a resposta' },
    ],
  },
  {
    title: 'Avanço automático',
    note: 'Liga durante o estudo pelo botão "Auto" (ou Shift+A).',
    fields: [
      { key: 'seconds_to_show_question', type: 'number', min: 0, step: 0.5, label: 'Segundos para mostrar a pergunta', help: '0 desliga.' },
      { key: 'seconds_to_show_answer', type: 'number', min: 0, step: 0.5, label: 'Segundos para mostrar a resposta', help: '0 desliga.' },
      { key: 'wait_for_audio', type: 'toggle', label: 'Esperar o áudio terminar' },
      { key: 'question_action', type: 'select', label: 'Ação da pergunta', options: opt('Mostrar resposta', 'Mostrar lembrete') },
      {
        key: 'answer_action',
        type: 'select',
        label: 'Ação da resposta',
        options: opt('Enterrar cartão', 'Responder Errei', 'Responder Bom', 'Responder Difícil', 'Mostrar lembrete'),
      },
    ],
  },
  {
    title: 'Avançado',
    fields: [{ key: 'maximum_review_interval', type: 'number', min: 1, label: 'Intervalo máximo (dias)' }],
  },
]

const LIMIT_TABS = [
  { key: 'preset', label: 'Preset' },
  { key: 'deck', label: 'Esse baralho' },
  { key: 'today', label: 'Somente hoje' },
]

function initialTab(overrides, kind, today) {
  if (overrides?.[`${kind}_today`]?.date === today) return 'today'
  if (overrides?.[`${kind}_limit`] != null) return 'deck'
  return 'preset'
}

export default function DeckOptions() {
  const { deckId } = useParams()
  const navigate = useNavigate()
  const { userId, settings, updateSettings } = useAnki()
  const today = useMemo(() => ankiDay(new Date(), settings.next_day_starts_at).today, [settings.next_day_starts_at])

  const [decks, setDecks] = useState([])
  const [presets, setPresets] = useState([])
  const [presetId, setPresetId] = useState(null)
  const [config, setConfig] = useState(null)
  const [overrides, setOverrides] = useState({})
  const [tabs, setTabs] = useState({ new: 'preset', review: 'preset' })
  const [limitValues, setLimitValues] = useState({})
  const [globals, setGlobals] = useState({})
  const [stepText, setStepText] = useState({})
  const [paramsText, setParamsText] = useState('')
  const [menu, setMenu] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const deck = decks.find((d) => d.id === deckId)
  const tree = useMemo(() => buildTree(decks), [decks])

  const applyPreset = useCallback((preset) => {
    const c = withDefaults(preset?.config)
    setPresetId(preset?.id ?? null)
    setConfig(c)
    setStepText({ learn_steps: stepsToText(c.learn_steps), relearn_steps: stepsToText(c.relearn_steps) })
    setParamsText((c.fsrs_params || []).join(', '))
  }, [])

  const load = useCallback(async () => {
    const { decks: ds, presets: ps } = await loadDecksAndPresets(supabase)
    setDecks(ds)
    setPresets(ps)
    const d = ds.find((x) => x.id === deckId)
    if (!d) return
    const p = ps.find((x) => x.id === d.preset_id) || ps.find((x) => x.id === settings.default_preset_id)
    applyPreset(p)
    const o = d.overrides || {}
    setOverrides(o)
    const t = { new: initialTab(o, 'new', today), review: initialTab(o, 'review', today) }
    setTabs(t)
    setLimitValues({
      new: { deck: o.new_limit ?? '', today: o.new_today?.date === today ? o.new_today.limit : '' },
      review: { deck: o.review_limit ?? '', today: o.review_today?.date === today ? o.review_today.limit : '' },
    })
    setGlobals({
      new_ignore_review_limit: settings.new_ignore_review_limit,
      apply_all_parent_limits: settings.apply_all_parent_limits,
      next_day_starts_at: settings.next_day_starts_at,
      learn_ahead_mins: settings.learn_ahead_mins,
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckId])

  useEffect(() => {
    load().catch((err) => {
      console.error(err)
      setError('Não foi possível carregar as opções.')
    })
  }, [load])

  if (!deck || !config) return error ? <p className="error">{error}</p> : <div className="page-loading">Carregando...</div>

  const usage = (id) => decks.filter((d) => (d.preset_id || settings.default_preset_id) === id).length
  const preset = presets.find((p) => p.id === presetId)
  const set = (key, value) => setConfig((c) => ({ ...c, [key]: value }))

  // ---------- montar o que vai ser salvo ----------

  function buildOverrides() {
    const o = { ...overrides }
    for (const kind of ['new', 'review']) {
      const tab = tabs[kind]
      const v = limitValues[kind]
      if (tab === 'preset') {
        o[`${kind}_limit`] = null
        o[`${kind}_today`] = null
      } else if (tab === 'deck') {
        if (v.deck === '' || v.deck == null) throw new Error(`Informe o limite de ${kind === 'new' ? 'novos' : 'revisões'} desse baralho.`)
        o[`${kind}_limit`] = Number(v.deck)
        o[`${kind}_today`] = null
      } else {
        if (v.today === '' || v.today == null) throw new Error(`Informe o limite de ${kind === 'new' ? 'novos' : 'revisões'} de hoje.`)
        o[`${kind}_today`] = { date: today, limit: Number(v.today) }
      }
    }
    return o
  }

  function buildConfig() {
    const c = { ...config }
    for (const key of ['learn_steps', 'relearn_steps']) {
      const parsed = parseSteps(stepText[key] || '')
      if (!parsed) throw new Error('Etapas inválidas. Use algo como "1m 10m 1d".')
      c[key] = parsed
    }
    const params = paramsText
      .split(/[\s,;]+/)
      .filter(Boolean)
      .map(Number)
    if (params.some((x) => !Number.isFinite(x))) throw new Error('Parâmetros do FSRS inválidos.')
    if (params.length && ![17, 19, 21].includes(params.length)) throw new Error('O FSRS usa 17, 19 ou 21 parâmetros.')
    c.fsrs_params = params
    c.desired_retention = Math.min(0.99, Math.max(0.7, Number(c.desired_retention) || 0.9))
    return c
  }

  async function save(applyToSubdecks) {
    setError('')
    setInfo('')
    let cfg
    let ovr
    try {
      cfg = buildConfig()
      ovr = buildOverrides()
    } catch (err) {
      setError(err.message)
      return
    }
    setSaving(true)
    try {
      const { error: e1 } = await supabase.from('anki_presets').update({ config: cfg, nome: preset.nome }).eq('id', presetId)
      if (e1) throw e1
      const { error: e2 } = await supabase.from('anki_decks').update({ preset_id: presetId, overrides: ovr }).eq('id', deckId)
      if (e2) throw e2
      if (applyToSubdecks) {
        const ids = subtreeIds(tree, deckId).filter((id) => id !== deckId)
        if (ids.length) {
          const { error: e3 } = await supabase.from('anki_decks').update({ preset_id: presetId }).in('id', ids)
          if (e3) throw e3
        }
      }
      const changed = Object.entries(globals).some(([k, v]) => settings[k] !== v)
      if (changed) await updateSettings(globals)
      navigate(-1)
    } catch (err) {
      console.error(err)
      setError('Não foi possível salvar as opções.')
      setSaving(false)
    }
  }

  // ---------- presets ----------

  async function addPreset(clone) {
    setMenu(false)
    const nome = window.prompt(clone ? 'Nome do preset clonado:' : 'Nome do novo preset:', clone ? `${preset.nome} (cópia)` : '')
    if (!nome?.trim()) return
    let cfg = {}
    if (clone) {
      try {
        cfg = buildConfig()
      } catch (err) {
        setError(err.message)
        return
      }
    }
    const { data, error } = await supabase.from('anki_presets').insert({ user_id: userId, nome: nome.trim(), config: cfg }).select('*').single()
    if (error) {
      setError('Não foi possível criar o preset.')
      return
    }
    setPresets((p) => [...p, data])
    applyPreset(data)
  }

  async function renamePreset() {
    setMenu(false)
    const nome = window.prompt('Novo nome do preset:', preset.nome)?.trim()
    if (!nome) return
    const { error } = await supabase.from('anki_presets').update({ nome }).eq('id', presetId)
    if (error) {
      setError('Não foi possível renomear.')
      return
    }
    setPresets((ps) => ps.map((p) => (p.id === presetId ? { ...p, nome } : p)))
  }

  async function removePreset() {
    setMenu(false)
    if (presetId === settings.default_preset_id) {
      setError('O preset padrão não pode ser removido.')
      return
    }
    const n = usage(presetId)
    if (!window.confirm(`Remover o preset "${preset.nome}"?${n ? ` ${n} baralho(s) voltam para o preset padrão.` : ''}`)) return
    const { error: e1 } = await supabase.from('anki_decks').update({ preset_id: settings.default_preset_id }).eq('preset_id', presetId)
    const { error: e2 } = await supabase.from('anki_presets').delete().eq('id', presetId)
    if (e1 || e2) {
      setError('Não foi possível remover o preset.')
      return
    }
    const rest = presets.filter((p) => p.id !== presetId)
    setPresets(rest)
    setDecks((ds) => ds.map((d) => (d.preset_id === presetId ? { ...d, preset_id: settings.default_preset_id } : d)))
    applyPreset(rest.find((p) => p.id === settings.default_preset_id))
  }

  // ---------- campos ----------

  const isDefault = (key) => JSON.stringify(config[key]) === JSON.stringify(DEFAULT_PRESET_CONFIG[key])
  const resetButton = (key, onReset) =>
    !isDefault(key) && (
      <button type="button" className="anki-reset" title="Voltar ao padrão" onClick={onReset || (() => set(key, DEFAULT_PRESET_CONFIG[key]))}>
        ↺
      </button>
    )

  function renderField(f) {
    if (f.type === 'toggle') {
      return (
        <label key={f.key} className="anki-opt anki-opt-toggle">
          <span>{f.label}</span>
          <input type="checkbox" checked={Boolean(config[f.key])} onChange={(e) => set(f.key, e.target.checked)} />
        </label>
      )
    }
    let control
    if (f.type === 'select') {
      control = (
        <select value={config[f.key]} onChange={(e) => set(f.key, Number(e.target.value))}>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )
    } else if (f.type === 'steps') {
      control = (
        <input
          value={stepText[f.key] ?? ''}
          onChange={(e) => setStepText((s) => ({ ...s, [f.key]: e.target.value }))}
          placeholder="ex: 1m 10m"
        />
      )
    } else if (f.type === 'params') {
      control = <textarea rows={3} value={paramsText} onChange={(e) => setParamsText(e.target.value)} placeholder="Padrão do FSRS-6" />
    } else {
      control = (
        <input
          type="number"
          min={f.min}
          max={f.max}
          step={f.step || 1}
          value={config[f.key]}
          onChange={(e) => set(f.key, e.target.value === '' ? '' : Number(e.target.value))}
        />
      )
    }
    const reset =
      f.type === 'steps'
        ? resetButton(f.key, () => {
            set(f.key, DEFAULT_PRESET_CONFIG[f.key])
            setStepText((s) => ({ ...s, [f.key]: stepsToText(DEFAULT_PRESET_CONFIG[f.key]) }))
          })
        : f.type === 'params'
          ? null
          : resetButton(f.key)
    return (
      <div key={f.key} className="anki-opt">
        <div className="anki-opt-label">
          <span>{f.label}</span>
          {f.help && <small>{f.help}</small>}
        </div>
        <div className="anki-opt-control">
          {control}
          {reset}
        </div>
      </div>
    )
  }

  function renderLimit(kind, label, presetKey) {
    const tab = tabs[kind]
    const value = tab === 'preset' ? config[presetKey] : limitValues[kind][tab]
    const onChange = (raw) => {
      const v = raw === '' ? '' : Math.max(0, Number(raw))
      if (tab === 'preset') set(presetKey, v)
      else setLimitValues((lv) => ({ ...lv, [kind]: { ...lv[kind], [tab]: v } }))
    }
    return (
      <div className="anki-opt anki-opt-limit">
        <div className="anki-opt-label">
          <span>{label}</span>
        </div>
        <div className="anki-opt-control anki-limit-control">
          <div className="anki-limit-tabs">
            {LIMIT_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={tab === t.key ? 'active' : ''}
                onClick={() => {
                  setTabs((s) => ({ ...s, [kind]: t.key }))
                  if (t.key !== 'preset' && (limitValues[kind][t.key] === '' || limitValues[kind][t.key] == null)) {
                    setLimitValues((lv) => ({ ...lv, [kind]: { ...lv[kind], [t.key]: config[presetKey] } }))
                  }
                }}
              >
                {t.label}
              </button>
            ))}
          </div>
          <input type="number" min={0} value={value ?? ''} onChange={(e) => onChange(e.target.value)} />
        </div>
      </div>
    )
  }

  return (
    <div className="anki-options">
      <div className="card anki-options-top">
        <div className="anki-options-title">
          <button type="button" className="link-button" onClick={() => navigate(-1)}>
            ← Voltar
          </button>
          <strong>Opções para {deck.nome.split('::').pop()}</strong>
        </div>
        <div className="anki-preset-bar">
          <select value={presetId || ''} onChange={(e) => applyPreset(presets.find((p) => p.id === e.target.value))}>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.nome} (usado por {usage(p.id)} {usage(p.id) === 1 ? 'baralho' : 'baralhos'})
              </option>
            ))}
          </select>
          <span className="anki-save-group">
            <button type="button" onClick={() => save(false)} disabled={saving}>
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
            <button type="button" className="anki-save-more" onClick={() => setMenu((v) => !v)} aria-label="Mais ações">
              ▾
            </button>
            {menu && (
              <span className="anki-menu">
                <button type="button" onClick={() => addPreset(false)}>
                  Adicionar preset
                </button>
                <button type="button" onClick={() => addPreset(true)}>
                  Clonar preset
                </button>
                <button type="button" onClick={renamePreset}>
                  Renomear preset
                </button>
                <button type="button" className="danger" onClick={removePreset}>
                  Remover preset
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenu(false)
                    save(true)
                  }}
                >
                  Salvar em todos os sub-baralhos
                </button>
              </span>
            )}
          </span>
        </div>
        {error && <p className="error">{error}</p>}
        {info && <p className="info">{info}</p>}
      </div>

      <section className="card anki-opt-section">
        <h2>Limites diários</h2>
        {renderLimit('new', 'Novos cartões/dia', 'new_per_day')}
        {renderLimit('review', 'Revisões máximas/dia', 'reviews_per_day')}
        <label className="anki-opt anki-opt-toggle">
          <span>
            Novos cartões ignoram o limite de revisão <small className="anki-global">vale pra todos os baralhos</small>
          </span>
          <input
            type="checkbox"
            checked={Boolean(globals.new_ignore_review_limit)}
            onChange={(e) => setGlobals((g) => ({ ...g, new_ignore_review_limit: e.target.checked }))}
          />
        </label>
        <label className="anki-opt anki-opt-toggle">
          <span>
            Os limites começam do baralho superior <small className="anki-global">vale pra todos os baralhos</small>
          </span>
          <input
            type="checkbox"
            checked={Boolean(globals.apply_all_parent_limits)}
            onChange={(e) => setGlobals((g) => ({ ...g, apply_all_parent_limits: e.target.checked }))}
          />
        </label>
      </section>

      {SECTIONS.map((s) => (
        <section key={s.title} className="card anki-opt-section">
          <h2>{s.title}</h2>
          {s.note && <p className="anki-opt-note">{s.note}</p>}
          {s.fields.map(renderField)}
          {s.title === 'Avançado' && (
            <>
              <div className="anki-opt">
                <div className="anki-opt-label">
                  <span>Próximo dia começa às (hora)</span>
                  <small>Vale pra todos os baralhos.</small>
                </div>
                <div className="anki-opt-control">
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={globals.next_day_starts_at}
                    onChange={(e) => setGlobals((g) => ({ ...g, next_day_starts_at: Math.min(23, Math.max(0, Number(e.target.value))) }))}
                  />
                </div>
              </div>
              <div className="anki-opt">
                <div className="anki-opt-label">
                  <span>Limite de antecipação da aprendizagem (min)</span>
                  <small>Quando acabam os outros cartões, mostra os de aprendizagem que vencem dentro desse tempo.</small>
                </div>
                <div className="anki-opt-control">
                  <input
                    type="number"
                    min={0}
                    value={globals.learn_ahead_mins}
                    onChange={(e) => setGlobals((g) => ({ ...g, learn_ahead_mins: Math.max(0, Number(e.target.value)) }))}
                  />
                </div>
              </div>
            </>
          )}
        </section>
      ))}
    </div>
  )
}

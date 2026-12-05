import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import NoteEditor from './NoteEditor'
import { CARD_COLUMNS, chunk, fetchAll, loadDecksAndPresets, parseTags } from '../../lib/anki/data.js'
import { withDefaults } from '../../lib/anki/defaults.js'
import { stripHtml } from '../../lib/anki/render.js'
import { compileSearch } from '../../lib/anki/search.js'
import { ankiDay, cardToPatch, forget } from '../../lib/anki/scheduler.js'

const PAGE = 200

const COLUMNS = [
  { key: 'sort', label: 'Campo de ordenação', get: (c) => c._sort.toLowerCase() },
  { key: 'card', label: 'Cartão', get: (c) => c._template },
  { key: 'deck', label: 'Baralho', get: (c) => c._deck },
  { key: 'due', label: 'Vencimento', get: (c) => (c.state === 0 ? Number.MAX_SAFE_INTEGER - 1e9 + c.position : new Date(c.due).getTime()) },
  { key: 'ivl', label: 'Intervalo', get: (c) => c.scheduled_days },
  { key: 'reps', label: 'Revisões', get: (c) => c.reps },
  { key: 'lapses', label: 'Lapsos', get: (c) => c.lapses },
]

export default function Browser() {
  const { settings } = useAnki()
  const day = useMemo(() => ankiDay(new Date(), settings.next_day_starts_at), [settings.next_day_starts_at])
  const [data, setData] = useState(null)
  const [query, setQuery] = useState('')
  const [applied, setApplied] = useState('')
  const [sort, setSort] = useState({ key: 'sort', dir: 1 })
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState(new Set())
  const [active, setActive] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')

  const load = useCallback(async () => {
    setError('')
    try {
      const [{ decks, presets }, typesRes, notes, cards] = await Promise.all([
        loadDecksAndPresets(supabase),
        supabase.from('anki_note_types').select('*'),
        fetchAll(() => supabase.from('anki_notes').select('id, note_type_id, fields, tags, created_at, updated_at').order('id')),
        fetchAll(() => supabase.from('anki_cards').select(CARD_COLUMNS).order('id')),
      ])
      if (typesRes.error) throw typesRes.error
      setData({ decks, presets, noteTypes: typesRes.data, notes, cards })
    } catch (err) {
      console.error(err)
      setError('Não foi possível carregar os cartões.')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const enriched = useMemo(() => {
    if (!data) return []
    const deckById = new Map(data.decks.map((d) => [d.id, d]))
    const typeById = new Map(data.noteTypes.map((t) => [t.id, t]))
    const noteById = new Map(data.notes.map((n) => [n.id, n]))
    return data.cards
      .map((c) => {
        const note = noteById.get(c.note_id)
        const type = note && typeById.get(note.note_type_id)
        if (!type) return null
        const sortedFields = [...type.fields].sort((a, b) => a.ord - b.ord)
        const fields = {}
        sortedFields.forEach((f, i) => {
          fields[f.name.toLowerCase()] = note.fields[i] ?? ''
        })
        const template = type.kind === 'cloze' ? `Omissão ${c.ord + 1}` : type.templates.find((t) => t.ord === c.ord)?.name || `Cartão ${c.ord + 1}`
        return {
          ...c,
          _note: note,
          _typeObj: type,
          _type: type.nome,
          _template: template,
          _deck: deckById.get(c.deck_id)?.nome || '',
          _tags: note.tags || [],
          _fields: fields,
          _text: stripHtml(note.fields.join(' ')),
          _sort: stripHtml(note.fields[type.sort_field] ?? note.fields[0] ?? ''),
        }
      })
      .filter(Boolean)
  }, [data])

  const results = useMemo(() => {
    let match
    try {
      match = compileSearch(applied, { day })
    } catch {
      match = () => false
    }
    const col = COLUMNS.find((c) => c.key === sort.key)
    return enriched
      .filter(match)
      .sort((a, b) => {
        const x = col.get(a)
        const y = col.get(b)
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir
      })
  }, [enriched, applied, sort, day])

  const selectedCards = results.filter((c) => selected.has(c.id))

  function toggle(id) {
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })
  }

  async function run(label, fn) {
    if (!selectedCards.length || busy) return
    setBusy(true)
    setError('')
    setInfo('')
    try {
      await fn(selectedCards)
      setInfo(label)
      await load()
    } catch (err) {
      console.error(err)
      setError('Não foi possível aplicar a ação.')
    } finally {
      setBusy(false)
    }
  }

  const updateCards = async (cards, patch) => {
    for (const part of chunk(cards.map((c) => c.id), 300)) {
      const { error } = await supabase.from('anki_cards').update(patch).in('id', part)
      if (error) throw error
    }
  }

  const presetConfig = (deckId) => {
    const deck = data.decks.find((d) => d.id === deckId)
    const preset = data.presets.find((p) => p.id === deck?.preset_id) || data.presets.find((p) => p.id === settings.default_preset_id)
    return withDefaults(preset?.config)
  }

  const actions = {
    moveDeck: (deckId) => run('Cartões movidos.', (cards) => updateCards(cards, { deck_id: deckId })),
    suspend: () =>
      run('Suspensão alterada.', async (cards) => {
        const allSuspended = cards.every((c) => c.suspended)
        await updateCards(cards, { suspended: !allSuspended })
      }),
    unbury: () => run('Cartões desenterrados.', (cards) => updateCards(cards, { buried_until: null })),
    flag: (flag) => run('Bandeira alterada.', (cards) => updateCards(cards, { flag })),
    forget: () => {
      if (!window.confirm(`Voltar ${selectedCards.length} cartão(ões) para "novo"?`)) return
      run('Cartões voltaram para novo.', async (cards) => {
        for (const c of cards) {
          const { card } = forget(c, presetConfig(c.deck_id), new Date())
          const { error } = await supabase.from('anki_cards').update(cardToPatch(card)).eq('id', c.id)
          if (error) throw error
        }
      })
    },
    addTags: () => {
      const tags = parseTags(window.prompt('Tags para adicionar (separadas por espaço):') || '')
      if (!tags.length) return
      run('Tags adicionadas.', async (cards) => {
        for (const note of new Map(cards.map((c) => [c.note_id, c._note])).values()) {
          const next = [...new Set([...(note.tags || []), ...tags])]
          const { error } = await supabase.from('anki_notes').update({ tags: next }).eq('id', note.id)
          if (error) throw error
        }
      })
    },
    removeTags: () => {
      const tags = new Set(parseTags(window.prompt('Tags para remover (separadas por espaço):') || ''))
      if (!tags.size) return
      run('Tags removidas.', async (cards) => {
        for (const note of new Map(cards.map((c) => [c.note_id, c._note])).values()) {
          const next = (note.tags || []).filter((t) => !tags.has(t))
          const { error } = await supabase.from('anki_notes').update({ tags: next }).eq('id', note.id)
          if (error) throw error
        }
      })
    },
    deleteNotes: () => {
      const noteIds = [...new Set(selectedCards.map((c) => c.note_id))]
      if (!window.confirm(`Apagar ${noteIds.length} nota(s) e todos os cartões delas? Isso não pode ser desfeito.`)) return
      run('Notas apagadas.', async () => {
        for (const part of chunk(noteIds, 300)) {
          const { error } = await supabase.from('anki_notes').delete().in('id', part)
          if (error) throw error
        }
        setSelected(new Set())
        setActive(null)
      })
    },
  }

  const dueText = (c) => {
    if (c.suspended) return '(suspenso)'
    if (c.buried_until && c.buried_until >= day.today) return '(enterrado)'
    if (c.state === 0) return `Novo #${c.position + 1}`
    const d = new Date(c.due)
    return c.state === 1 || c.state === 3
      ? d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : d.toLocaleDateString('pt-BR')
  }

  if (!data) return error ? <p className="error">{error}</p> : <div className="page-loading">Carregando...</div>

  const activeCard = active && enriched.find((c) => c.id === active)

  return (
    <div className="anki-browser">
      <form
        className="card anki-search"
        onSubmit={(e) => {
          e.preventDefault()
          setApplied(query)
          setLimit(PAGE)
          setSelected(new Set())
        }}
      >
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder='Buscar: palavra, "frase", deck:Nome, tag:x, is:due, is:new, flag:1, Campo:valor...'
        />
        <button type="submit">Buscar</button>
      </form>

      {error && <p className="error">{error}</p>}
      {info && <p className="info">{info}</p>}

      <div className="card anki-browser-card">
        <div className="anki-browser-bar">
          <span>
            {results.length} {results.length === 1 ? 'cartão' : 'cartões'}
            {selectedCards.length > 0 && ` · ${selectedCards.length} selecionado(s)`}
          </span>
          {selectedCards.length > 0 && (
            <span className="anki-bulk">
              <select value="" onChange={(e) => e.target.value && actions.moveDeck(e.target.value)} disabled={busy}>
                <option value="">Mudar baralho...</option>
                {data.decks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.nome}
                  </option>
                ))}
              </select>
              <select value="" onChange={(e) => e.target.value !== '' && actions.flag(Number(e.target.value))} disabled={busy}>
                <option value="">Bandeira...</option>
                <option value="0">Sem bandeira</option>
                {['Vermelha', 'Laranja', 'Verde', 'Azul', 'Rosa', 'Turquesa', 'Roxa'].map((l, i) => (
                  <option key={l} value={i + 1}>
                    {l}
                  </option>
                ))}
              </select>
              <button type="button" className="link-button" onClick={actions.suspend} disabled={busy}>
                Suspender/reativar
              </button>
              <button type="button" className="link-button" onClick={actions.unbury} disabled={busy}>
                Desenterrar
              </button>
              <button type="button" className="link-button" onClick={actions.forget} disabled={busy}>
                Esquecer
              </button>
              <button type="button" className="link-button" onClick={actions.addTags} disabled={busy}>
                + Tags
              </button>
              <button type="button" className="link-button" onClick={actions.removeTags} disabled={busy}>
                − Tags
              </button>
              <button type="button" className="link-button danger" onClick={actions.deleteNotes} disabled={busy}>
                Apagar notas
              </button>
            </span>
          )}
        </div>

        <div className="anki-table-scroll">
          <table className="table anki-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    checked={results.length > 0 && results.slice(0, limit).every((c) => selected.has(c.id))}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(results.slice(0, limit).map((c) => c.id)) : new Set())
                    }
                    title="Selecionar os visíveis"
                  />
                </th>
                {COLUMNS.map((col) => (
                  <th key={col.key}>
                    <button
                      type="button"
                      className="anki-th"
                      onClick={() => setSort((s) => ({ key: col.key, dir: s.key === col.key ? -s.dir : 1 }))}
                    >
                      {col.label}
                      {sort.key === col.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {results.slice(0, limit).map((c) => (
                <tr
                  key={c.id}
                  className={`${c.id === active ? 'active' : ''}${c.suspended ? ' suspended' : ''}${c.flag ? ` flag-${c.flag}` : ''}`}
                  onClick={() => setActive(c.id)}
                >
                  <td onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} />
                  </td>
                  <td data-label="Campo">{c._sort.slice(0, 80) || '—'}</td>
                  <td data-label="Cartão">{c._template}</td>
                  <td data-label="Baralho">{c._deck}</td>
                  <td data-label="Vencimento">{dueText(c)}</td>
                  <td data-label="Intervalo">{c.state === 2 ? `${c.scheduled_days} d` : '—'}</td>
                  <td data-label="Revisões">{c.reps}</td>
                  <td data-label="Lapsos">{c.lapses}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {results.length > limit && (
          <button type="button" className="link-button" onClick={() => setLimit((l) => l + PAGE)}>
            Mostrar mais {Math.min(PAGE, results.length - limit)}
          </button>
        )}
      </div>

      {activeCard && (
        <div className="card anki-browser-editor">
          <h3>Editar nota</h3>
          <NoteEditor
            key={activeCard.note_id}
            note={activeCard._note}
            noteType={activeCard._typeObj}
            onSaved={() => {
              setInfo('Nota salva.')
              load()
            }}
            onCancel={() => setActive(null)}
          />
        </div>
      )}
    </div>
  )
}

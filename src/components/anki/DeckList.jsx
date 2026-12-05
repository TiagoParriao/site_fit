import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import { createDeckPath, loadDecksAndPresets, loadRawCounts } from '../../lib/anki/data.js'
import { buildTree, deckCounts, displayName, presetResolver, remainingLimits, subtreeIds } from '../../lib/anki/queue.js'
import { ankiDay } from '../../lib/anki/scheduler.js'

export default function DeckList() {
  const { userId, settings } = useAnki()
  const navigate = useNavigate()
  const [decks, setDecks] = useState([])
  const [presets, setPresets] = useState([])
  const [raw, setRaw] = useState(new Map())
  const [studied, setStudied] = useState(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [menuFor, setMenuFor] = useState(null)

  const day = useMemo(() => ankiDay(new Date(), settings.next_day_starts_at), [settings.next_day_starts_at])

  const load = useCallback(async () => {
    setError('')
    try {
      const [dp, counts] = await Promise.all([loadDecksAndPresets(supabase), loadRawCounts(supabase, day)])
      setDecks(dp.decks)
      setPresets(dp.presets)
      setRaw(counts.raw)
      setStudied(counts.studied)
    } catch (err) {
      console.error(err)
      setError('Não foi possível carregar os baralhos.')
    } finally {
      setLoading(false)
    }
  }, [day])

  useEffect(() => {
    load()
  }, [load])

  const tree = useMemo(() => buildTree(decks), [decks])
  const counts = useMemo(() => {
    if (!decks.length) return new Map()
    const configFor = presetResolver(tree, new Map(presets.map((p) => [p.id, p])), settings.default_preset_id)
    const rem = remainingLimits(tree, configFor, studied, settings, day.today)
    return deckCounts(tree, raw, rem, settings)
  }, [decks.length, tree, presets, studied, settings, day.today, raw])

  const studiedTotal = useMemo(() => {
    let n = 0
    let r = 0
    for (const s of studied.values()) {
      n += s.new
      r += s.review
    }
    return { n, r }
  }, [studied])

  async function handleCreate() {
    const nome = window.prompt('Nome do baralho (use "Pai::Filho" pra criar um sub-baralho):')
    if (!nome?.trim()) return
    setError('')
    try {
      await createDeckPath(supabase, userId, nome.trim(), settings.default_preset_id, new Map(decks.map((d) => [d.nome, d])))
      load()
    } catch (err) {
      console.error(err)
      setError('Não foi possível criar o baralho.')
    }
  }

  async function handleRename(deck) {
    setMenuFor(null)
    const novo = window.prompt('Novo nome (com "::" pra mudar de pai):', deck.nome)?.trim()
    if (!novo || novo === deck.nome) return
    const ids = subtreeIds(tree, deck.id)
    const names = new Set(decks.map((d) => d.nome))
    const renames = ids.map((id) => {
      const d = tree.byId.get(id)
      return { id, nome: novo + d.nome.slice(deck.nome.length) }
    })
    if (renames.some((r) => names.has(r.nome) && !ids.includes(tree.byName.get(r.nome)?.id))) {
      setError('Já existe um baralho com esse nome.')
      return
    }
    setError('')
    // Renomeia do mais fundo pro mais raso só pra não esbarrar em nome repetido no meio do caminho.
    for (const r of renames.sort((a, b) => b.nome.length - a.nome.length)) {
      const { error } = await supabase.from('anki_decks').update({ nome: r.nome }).eq('id', r.id)
      if (error) {
        setError('Não foi possível renomear o baralho.')
        break
      }
    }
    // Cria os pais que o novo nome pedir (ex: "Novo::Pai::Filho").
    await createDeckPath(supabase, userId, novo, deck.preset_id, new Map(decks.map((d) => [d.nome, d])))
    load()
  }

  async function handleDelete(deck) {
    setMenuFor(null)
    const ids = subtreeIds(tree, deck.id)
    const total = ids.reduce((s, id) => s + (raw.get(id)?.new || 0) + (raw.get(id)?.review || 0) + (raw.get(id)?.learn || 0), 0)
    const msg =
      ids.length > 1
        ? `Apagar "${deck.nome}" e ${ids.length - 1} sub-baralho(s), com todos os cartões?`
        : `Apagar o baralho "${deck.nome}" com todos os cartões?`
    if (!window.confirm(`${msg}${total ? ` (pelo menos ${total} cartões a estudar)` : ''} Isso não pode ser desfeito.`)) return
    const { error } = await supabase.rpc('anki_delete_decks', { p_deck_ids: ids })
    if (error) {
      console.error(error)
      setError('Não foi possível apagar o baralho.')
      return
    }
    load()
  }

  async function toggleCollapse(deck) {
    setDecks((prev) => prev.map((d) => (d.id === deck.id ? { ...d, collapsed: !d.collapsed } : d)))
    await supabase.from('anki_decks').update({ collapsed: !deck.collapsed }).eq('id', deck.id)
  }

  function renderDeck(id, depth) {
    const deck = tree.byId.get(id)
    const c = counts.get(id) || { new: 0, learn: 0, review: 0 }
    const kids = tree.children.get(id)
    return (
      <div key={id}>
        <div className="anki-deck-row" style={{ '--depth': depth }}>
          <span className="anki-deck-name">
            {kids.length > 0 ? (
              <button type="button" className="anki-collapse" onClick={() => toggleCollapse(deck)} title={deck.collapsed ? 'Expandir' : 'Recolher'}>
                {deck.collapsed ? '+' : '−'}
              </button>
            ) : (
              <span className="anki-collapse-spacer" />
            )}
            <button type="button" className="anki-deck-link" onClick={() => navigate(`/anki/estudar/${id}`)}>
              {displayName(deck.nome)}
            </button>
          </span>
          <span className={`anki-count anki-count-new${c.new ? '' : ' zero'}`}>{c.new}</span>
          <span className={`anki-count anki-count-learn${c.learn ? '' : ' zero'}`}>{c.learn}</span>
          <span className={`anki-count anki-count-review${c.review ? '' : ' zero'}`}>{c.review}</span>
          <span className="anki-deck-gear">
            <button type="button" className="icon-button" onClick={() => setMenuFor(menuFor === id ? null : id)} title="Opções do baralho">
              ⚙
            </button>
            {menuFor === id && (
              <span className="anki-menu">
                <button type="button" onClick={() => navigate(`/anki/opcoes/${id}`)}>
                  Opções
                </button>
                <button type="button" onClick={() => handleRename(deck)}>
                  Renomear
                </button>
                <button type="button" className="danger" onClick={() => handleDelete(deck)}>
                  Excluir
                </button>
              </span>
            )}
          </span>
        </div>
        {!deck.collapsed && kids.map((k) => renderDeck(k, depth + 1))}
      </div>
    )
  }

  if (loading) return <div className="page-loading">Carregando...</div>

  return (
    <div className="card anki-decks-card">
      {error && <p className="error">{error}</p>}
      {decks.length === 0 ? (
        <div className="anki-empty">
          <p>Você ainda não tem baralhos.</p>
          <p>
            <Link to="/anki/importar">Importe um arquivo do Anki (.apkg)</Link> ou crie um baralho do zero.
          </p>
        </div>
      ) : (
        <div className="anki-deck-table">
          <div className="anki-deck-row anki-deck-head">
            <span>Baralho</span>
            <span>Novos</span>
            <span>Aprend.</span>
            <span>Revisar</span>
            <span />
          </div>
          {tree.roots.map((id) => renderDeck(id, 0))}
        </div>
      )}
      <div className="anki-decks-footer">
        <button type="button" onClick={handleCreate}>
          Criar baralho
        </button>
        {(studiedTotal.n > 0 || studiedTotal.r > 0) && (
          <span className="anki-studied-today">
            Hoje: {studiedTotal.n} {studiedTotal.n === 1 ? 'novo' : 'novos'} e {studiedTotal.r}{' '}
            {studiedTotal.r === 1 ? 'revisão' : 'revisões'}.
          </span>
        )}
      </div>
    </div>
  )
}

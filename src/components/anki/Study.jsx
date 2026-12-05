import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import CardFrame from './CardFrame'
import NoteEditor from './NoteEditor'
import Modal from '../Modal'
import { CARD_COLUMNS, chunk, fetchAll, loadDecksAndPresets, loadRawCounts } from '../../lib/anki/data.js'
import {
  ancestorIds,
  buildSessionQueue,
  buildTree,
  deckCounts,
  displayName,
  presetResolver,
  remainingLimits,
  subtreeIds,
} from '../../lib/anki/queue.js'
import {
  RATINGS,
  STATE_NEW,
  STATE_REVIEW,
  ankiDay,
  answer,
  cardToPatch,
  forget,
  formatInterval,
  isIntradayLearning,
  isLeech,
  previewRatings,
  retrievability,
} from '../../lib/anki/scheduler.js'
import { renderAnswer, renderQuestion } from '../../lib/anki/render.js'
import { applyMediaUrls, mediaRefs } from '../../lib/anki/media.js'
import { unlockAudio } from '../../lib/anki/audioPlayer.js'

const FLAGS = [
  { value: 1, label: 'Vermelha', color: '#e5484d' },
  { value: 2, label: 'Laranja', color: '#f5a623' },
  { value: 3, label: 'Verde', color: '#30a46c' },
  { value: 4, label: 'Azul', color: '#3e8ef7' },
  { value: 5, label: 'Rosa', color: '#e93d82' },
  { value: 6, label: 'Turquesa', color: '#12a594' },
  { value: 7, label: 'Roxa', color: '#8e4ec6' },
]

const fmtClock = (ms) => {
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

const insertByDue = (list, row) => {
  const due = new Date(row.due).getTime()
  const i = list.findIndex((c) => new Date(c.due).getTime() > due)
  if (i === -1) list.push(row)
  else list.splice(i, 0, row)
}

export default function Study() {
  const { deckId } = useParams()
  const navigate = useNavigate()
  const { userId, settings, media } = useAnki()

  const [phase, setPhase] = useState('loading') // loading | overview | studying | waiting | done
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [base, setBase] = useState(null) // { decks, presets, tree, configFor, rem, overview }
  const [current, setCurrent] = useState(null) // { row, note, noteType, side, html, shownAt, answeredAt }
  const [counts, setCounts] = useState({ new: 0, learn: 0, review: 0 })
  const [waitUntil, setWaitUntil] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [menuOpen, setMenuOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [cardInfo, setCardInfo] = useState(null)
  const [autoAdvance, setAutoAdvance] = useState(false)
  const [playRequest, setPlayRequest] = useState(null)
  const [undoCount, setUndoCount] = useState(0)
  const [audioDoneAt, setAudioDoneAt] = useState(0)

  const queues = useRef({ main: [], learning: [] })
  const notes = useRef(new Map())
  const noteTypes = useRef(new Map())
  const undoStack = useRef([])
  const typedRef = useRef('')
  const warmedAudio = useRef(new Set())
  const writeChain = useRef(Promise.resolve())
  const day = useMemo(() => ankiDay(new Date(), settings.next_day_starts_at), [settings.next_day_starts_at])

  // ---------- carga inicial e visão geral ----------

  const loadBase = useCallback(async () => {
    setError('')
    try {
      const [{ decks, presets }, { raw, studied }] = await Promise.all([loadDecksAndPresets(supabase), loadRawCounts(supabase, day)])
      const tree = buildTree(decks)
      if (!tree.byId.has(deckId)) {
        setError('Baralho não encontrado.')
        setPhase('overview')
        return
      }
      const configFor = presetResolver(tree, new Map(presets.map((p) => [p.id, p])), settings.default_preset_id)
      const rem = remainingLimits(tree, configFor, studied, settings, day.today)
      const overview = deckCounts(tree, raw, rem, settings).get(deckId)
      setBase({ decks, presets, tree, configFor, rem, overview, raw })
      setPhase('overview')
    } catch (err) {
      console.error(err)
      setError('Não foi possível carregar o baralho.')
    }
  }, [deckId, day, settings])

  useEffect(() => {
    loadBase()
  }, [loadBase])

  const deck = base?.tree.byId.get(deckId)
  const deckConfig = deck ? base.configFor(deckId) : null

  // ---------- notas e renderização ----------

  const ensureNotes = useCallback(async (noteIds) => {
    const missing = [...new Set(noteIds)].filter((id) => !notes.current.has(id))
    if (!missing.length) return
    const typesReq = noteTypes.current.size ? null : supabase.from('anki_note_types').select('*')
    const [typesRes, ...noteResults] = await Promise.all([
      typesReq,
      ...chunk(missing, 150).map((part) => supabase.from('anki_notes').select('*').in('id', part)),
    ])
    if (typesRes) {
      if (typesRes.error) throw typesRes.error
      for (const t of typesRes.data) noteTypes.current.set(t.id, t)
    }
    for (const { data, error } of noteResults) {
      if (error) throw error
      for (const n of data) notes.current.set(n.id, n)
    }
  }, [])

  // Pede em segundo plano os links da mídia da resposta e dos próximos
  // cartões, pra não esperar o Supabase na hora de virar/avançar.
  const prefetchMedia = useCallback(
    (rows) => {
      const names = new Set()
      for (const row of rows) {
        const note = notes.current.get(row.note_id)
        const noteType = note && noteTypes.current.get(note.note_type_id)
        if (!noteType) continue
        const args = { noteType, note, card: row, deckName: '' }
        for (const n of mediaRefs(`${renderQuestion(args)}\n${renderAnswer(args, '')}\n${noteType.css || ''}`)) names.add(n)
      }
      if (!names.size) return
      media
        .resolve(names)
        .then((urls) => {
          // Baixa o áudio antes, pra ele sair assim que o cartão abrir.
          for (const [name, url] of urls) {
            if (!/\.(mp3|ogg|oga|opus|wav|m4a|aac|flac|webm)$/i.test(name) || warmedAudio.current.has(url)) continue
            warmedAudio.current.add(url)
            fetch(url).catch(() => {})
          }
        })
        .catch(() => {})
    },
    [media]
  )

  const renderSide = useCallback(
    async (row, side, typed) => {
      const note = notes.current.get(row.note_id)
      const noteType = noteTypes.current.get(note.note_type_id)
      const args = { noteType, note, card: row, deckName: base.tree.byId.get(row.deck_id)?.nome || '' }
      const raw = side === 'q' ? renderQuestion(args) : renderAnswer(args, typed)
      const names = mediaRefs(`${raw}\n${noteType.css || ''}`)
      const urls = names.size ? await media.resolve(names) : new Map()
      return { note, noteType, html: applyMediaUrls(raw, urls), css: applyMediaUrls(noteType.css || '', urls) }
    },
    [base, media]
  )

  const refreshCounts = useCallback((cur) => {
    const { main, learning } = queues.current
    const c = { new: 0, learn: learning.length, review: 0 }
    for (const r of main) {
      if (r.state === STATE_NEW) c.new++
      else c.review++
    }
    if (cur) {
      if (cur.state === STATE_NEW) c.new++
      else if (isIntradayLearning(cur)) c.learn++
      else c.review++
    }
    setCounts(c)
  }, [])

  // ---------- próximo cartão ----------

  const presentCard = useCallback(
    async (row) => {
      await ensureNotes([row.note_id, ...queues.current.main.slice(0, 8).map((c) => c.note_id)])
      const note = notes.current.get(row.note_id)
      if (!note || !noteTypes.current.get(note.note_type_id)) throw new Error('nota não encontrada')
      const rendered = await renderSide(row, 'q')
      typedRef.current = ''
      setCurrent({ row, ...rendered, side: 'q', shownAt: Date.now(), answeredAt: null })
      refreshCounts(row)
      setPhase('studying')
      setMenuOpen(false)
      if (!base.configFor(row.deck_id).disable_autoplay) setPlayRequest({ onlyAnswer: false, t: Date.now() })
      else setPlayRequest(null)
      prefetchMedia([row, ...queues.current.main.slice(0, 3)])
    },
    [ensureNotes, renderSide, refreshCounts, base, prefetchMedia]
  )

  const showNext = useCallback(async () => {
    const { main, learning } = queues.current
    const t = Date.now()
    const learnAhead = (settings.learn_ahead_mins ?? 20) * 60000
    let row = null
    if (learning.length && new Date(learning[0].due).getTime() <= t) row = learning.shift()
    else if (main.length) row = main.shift()
    else if (learning.length && new Date(learning[0].due).getTime() <= t + learnAhead) row = learning.shift()

    if (!row) {
      setCurrent(null)
      refreshCounts(null)
      if (learning.length) {
        setWaitUntil(new Date(learning[0].due).getTime())
        setPhase('waiting')
      } else setPhase('done')
      return
    }

    try {
      await presentCard(row)
    } catch (err) {
      console.error(err)
      setError('Não foi possível mostrar um cartão; pulando para o próximo.')
      showNext()
    }
  }, [settings.learn_ahead_mins, refreshCounts, presentCard])

  async function startSession() {
    setPhase('loading')
    setError('')
    setInfo('')
    try {
      const ids = subtreeIds(base.tree, deckId)
      const cards = await fetchAll(() =>
        supabase
          .from('anki_cards')
          .select(CARD_COLUMNS)
          .in('deck_id', ids)
          .eq('suspended', false)
          .or(`state.eq.0,due.lt."${day.end.toISOString()}"`)
          .order('id')
      )
      const q = buildSessionQueue({
        deckId,
        tree: base.tree,
        configFor: base.configFor,
        settings,
        rem: base.rem,
        cards,
        now: new Date(),
        day,
      })
      queues.current = { main: q.main, learning: q.learning }
      undoStack.current = []
      setUndoCount(0)
      await showNext()
    } catch (err) {
      console.error(err)
      setError('Não foi possível montar a sessão de estudo.')
      setPhase('overview')
    }
  }

  // Esperando o próximo cartão em aprendizagem: confere a cada segundo.
  useEffect(() => {
    if (phase !== 'waiting' && !(phase === 'studying' && deckConfig?.show_timer)) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [phase, deckConfig?.show_timer])

  useEffect(() => {
    if (phase === 'waiting' && waitUntil && now >= waitUntil - (settings.learn_ahead_mins ?? 20) * 60000) {
      setWaitUntil(null)
      showNext()
    }
  }, [phase, now, waitUntil, settings.learn_ahead_mins, showNext])

  // ---------- respostas ----------

  const enqueueWrite = (fn) => {
    writeChain.current = writeChain.current.then(fn).catch((err) => {
      console.error(err)
      setError('Uma alteração não foi salva no servidor. Recarregue a página para conferir.')
    })
    return writeChain.current
  }

  const showAnswer = useCallback(async () => {
    if (!current || current.side !== 'q') return
    const rendered = await renderSide(current.row, 'a', typedRef.current)
    setCurrent((c) => ({ ...c, ...rendered, side: 'a', answeredAt: Date.now() }))
    if (!base.configFor(current.row.deck_id).disable_autoplay) setPlayRequest({ onlyAnswer: true, t: Date.now() })
    else setPlayRequest(null)
  }, [current, renderSide, base])

  const rate = useCallback(
    (rating) => {
      if (!current || current.side !== 'a') return
      const { row } = current
      const config = base.configFor(row.deck_id)
      const at = new Date()
      const capMs = (config.cap_answer_time_to_secs || 60) * 1000
      const endMs = config.stop_timer_on_answer && current.answeredAt ? current.answeredAt : at.getTime()
      const duration = Math.min(Math.max(0, endMs - current.shownAt), capMs)

      const { card: next } = answer(row, config, at, rating)
      const patch = cardToPatch(next)
      const leech = rating === 1 && row.state === STATE_REVIEW && isLeech(next.lapses, config.leech_threshold)
      if (leech && config.leech_action === 0) patch.suspended = true

      const snapshot = { main: [...queues.current.main], learning: [...queues.current.learning] }
      const newRow = { ...row, ...patch }
      const revId = crypto.randomUUID()
      const undo = { prevRow: row, revId, buried: [], note: null, snapshot }

      // Enterrar irmãos (mesma nota) que ainda estão na fila de hoje.
      const buryKinds = (c) =>
        (config.bury_new && c.state === STATE_NEW) ||
        (config.bury_reviews && c.state === STATE_REVIEW) ||
        (config.bury_interday_learning && (c.state === 1 || c.state === 3) && !isIntradayLearning(c))
      const siblings = queues.current.main.filter((c) => c.note_id === row.note_id && c.id !== row.id && buryKinds(c))
      if (siblings.length) {
        const ids = new Set(siblings.map((s) => s.id))
        queues.current.main = queues.current.main.filter((c) => !ids.has(c.id))
        undo.buried = [...ids]
      }

      if (!patch.suspended && isIntradayLearning(newRow) && new Date(newRow.due) < day.end) {
        insertByDue(queues.current.learning, newRow)
      }

      const note = notes.current.get(row.note_id)
      if (leech) {
        undo.note = { id: note.id, tags: note.tags }
        const tags = note.tags.includes('leech') ? note.tags : [...note.tags, 'leech']
        notes.current.set(note.id, { ...note, tags })
        setInfo(
          config.leech_action === 0
            ? 'Cartão marcado como sanguessuga e suspenso.'
            : 'Cartão marcado como sanguessuga (tag "leech").'
        )
      } else setInfo('')

      undoStack.current.push(undo)
      setUndoCount(undoStack.current.length)

      enqueueWrite(async () => {
        const { error: e1 } = await supabase.from('anki_cards').update(patch).eq('id', row.id)
        if (e1) throw e1
        const { error: e2 } = await supabase.from('anki_revlog').insert({
          id: revId,
          user_id: userId,
          card_id: row.id,
          deck_id: row.deck_id,
          rating,
          kind: row.state,
          review_at: at.toISOString(),
          duration_ms: Math.round(duration),
          scheduled_days: next.scheduled_days,
          stability: next.stability,
          difficulty: next.difficulty,
          due: next.due.toISOString(),
        })
        if (e2) throw e2
        if (undo.buried.length) {
          const { error } = await supabase.from('anki_cards').update({ buried_until: day.today }).in('id', undo.buried)
          if (error) throw error
        }
        if (leech) {
          const { error } = await supabase.from('anki_notes').update({ tags: notes.current.get(note.id).tags }).eq('id', note.id)
          if (error) throw error
        }
      })
      showNext()
    },
    [current, base, day, userId, showNext]
  )

  const undoLast = useCallback(async () => {
    const u = undoStack.current.pop()
    if (!u) return
    setUndoCount(undoStack.current.length)
    queues.current = u.snapshot
    if (u.note) notes.current.set(u.note.id, { ...notes.current.get(u.note.id), tags: u.note.tags })
    const { id, ...restore } = u.prevRow
    enqueueWrite(async () => {
      const fields = cardToPatch({
        ...u.prevRow,
        due: new Date(u.prevRow.due),
        last_review: u.prevRow.last_review,
      })
      const { error: e1 } = await supabase.from('anki_cards').update({ ...fields, suspended: restore.suspended }).eq('id', id)
      if (e1) throw e1
      const { error: e2 } = await supabase.from('anki_revlog').delete().eq('id', u.revId)
      if (e2) throw e2
      if (u.buried.length) await supabase.from('anki_cards').update({ buried_until: null }).in('id', u.buried)
      if (u.note) await supabase.from('anki_notes').update({ tags: u.note.tags }).eq('id', u.note.id)
    })
    setInfo('Resposta desfeita.')
    try {
      await presentCard(u.prevRow)
    } catch (err) {
      console.error(err)
      showNext()
    }
  }, [presentCard, showNext])

  // ---------- ações do menu ----------

  const removeFromQueues = (pred) => {
    queues.current.main = queues.current.main.filter((c) => !pred(c))
    queues.current.learning = queues.current.learning.filter((c) => !pred(c))
  }

  async function buryCard(wholeNote) {
    if (!current) return
    const { row } = current
    removeFromQueues((c) => (wholeNote ? c.note_id === row.note_id : c.id === row.id))
    const q = supabase.from('anki_cards').update({ buried_until: day.today })
    enqueueWrite(async () => {
      const { error } = wholeNote ? await q.eq('note_id', row.note_id) : await q.eq('id', row.id)
      if (error) throw error
    })
    setInfo(wholeNote ? 'Nota enterrada até amanhã.' : 'Cartão enterrado até amanhã.')
    showNext()
  }

  async function suspendCard(wholeNote) {
    if (!current) return
    const { row } = current
    removeFromQueues((c) => (wholeNote ? c.note_id === row.note_id : c.id === row.id))
    const q = supabase.from('anki_cards').update({ suspended: true })
    enqueueWrite(async () => {
      const { error } = wholeNote ? await q.eq('note_id', row.note_id) : await q.eq('id', row.id)
      if (error) throw error
    })
    setInfo(wholeNote ? 'Nota suspensa.' : 'Cartão suspenso.')
    showNext()
  }

  async function setFlag(flag) {
    if (!current) return
    const next = current.row.flag === flag ? 0 : flag
    setCurrent((c) => ({ ...c, row: { ...c.row, flag: next } }))
    enqueueWrite(async () => {
      const { error } = await supabase.from('anki_cards').update({ flag: next }).eq('id', current.row.id)
      if (error) throw error
    })
    setMenuOpen(false)
  }

  async function forgetCard() {
    if (!current) return
    if (!window.confirm('Voltar este cartão para "novo"? O histórico de revisões continua guardado.')) return
    const { row } = current
    const { card } = forget(row, base.configFor(row.deck_id), new Date())
    removeFromQueues((c) => c.id === row.id)
    enqueueWrite(async () => {
      const { error } = await supabase.from('anki_cards').update(cardToPatch(card)).eq('id', row.id)
      if (error) throw error
    })
    setInfo('Cartão voltou para novo.')
    showNext()
  }

  async function openCardInfo() {
    setMenuOpen(false)
    const { row } = current
    const { data } = await supabase
      .from('anki_revlog')
      .select('rating, kind, review_at, duration_ms, scheduled_days')
      .eq('card_id', row.id)
      .order('review_at', { ascending: false })
    setCardInfo({ row, revlog: data || [] })
  }

  async function handleNoteSaved(updated) {
    setEditing(false)
    notes.current.set(updated.id, updated)
    const rendered = await renderSide(current.row, current.side, typedRef.current)
    setCurrent((c) => ({ ...c, ...rendered }))
  }

  // ---------- teclado ----------

  const handleKey = useCallback(
    (e) => {
      if (phase !== 'studying' || editing || cardInfo || !current) return
      const key = e.key
      if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'z') return undoLast()
      if ((e.ctrlKey || e.metaKey) && /^[1-7]$/.test(key)) return setFlag(Number(key))
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (key === ' ' || key === 'Enter') return current.side === 'q' ? showAnswer() : rate(3)
      if (current.side === 'a' && /^[1-4]$/.test(key)) return rate(Number(key))
      if (key === 'e' || key === 'E') return setEditing(true)
      if (key === 'r' || key === 'R' || key === 'F5') {
        const onlyAnswer = current.side === 'a' && base.configFor(current.row.deck_id).skip_question_when_replaying_answer
        return setPlayRequest({ onlyAnswer, t: Date.now() })
      }
      if (key === '-') return buryCard(false)
      if (key === '=') return buryCard(true)
      if (key === '@') return suspendCard(false)
      if (key === '!') return suspendCard(true)
      if (key === 'A' && e.shiftKey) return setAutoAdvance((v) => !v)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [phase, editing, cardInfo, current, showAnswer, rate, undoLast, base]
  )

  useEffect(() => {
    const onKey = (e) => {
      const t = e.target
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === ' ' || e.key === 'Enter') e.preventDefault()
      handleKey(e)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [handleKey])

  // Qualquer toque/tecla na página libera o som automático dos cartões
  // (e toca o que o navegador tiver bloqueado).
  useEffect(() => {
    const opts = { capture: true }
    window.addEventListener('pointerdown', unlockAudio, opts)
    window.addEventListener('keydown', unlockAudio, opts)
    return () => {
      window.removeEventListener('pointerdown', unlockAudio, opts)
      window.removeEventListener('keydown', unlockAudio, opts)
    }
  }, [])

  const onFrameMessage = useCallback(
    (m) => {
      if (m.type === 'typed') typedRef.current = m.value
      if (m.type === 'key') handleKey(m)
      if (m.type === 'audioDone') {
        setAudioDoneAt(Date.now())
        if (m.blocked) setInfo('O navegador segurou o som. Toque em qualquer lugar da página que ele toca, e daí em diante sai sozinho.')
      }
    },
    [handleKey]
  )

  // ---------- avanço automático ----------

  useEffect(() => {
    if (!autoAdvance || phase !== 'studying' || !current) return
    const config = base.configFor(current.row.deck_id)
    const secs = current.side === 'q' ? config.seconds_to_show_question : config.seconds_to_show_answer
    if (!secs) return
    const hasAudio = /data-sound=|data-tts-text=/.test(current.html)
    const willPlay = hasAudio && !config.disable_autoplay
    if (config.wait_for_audio && willPlay && audioDoneAt < (current.side === 'q' ? current.shownAt : current.answeredAt)) return
    const timer = setTimeout(() => {
      if (current.side === 'q') {
        if (config.question_action === 1) setInfo('Hora de mostrar a resposta.')
        else showAnswer()
      } else {
        const action = config.answer_action
        if (action === 0) buryCard(false)
        else if (action === 1) rate(1)
        else if (action === 2) rate(3)
        else if (action === 3) rate(2)
        else setInfo('Hora de responder.')
      }
    }, secs * 1000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoAdvance, phase, current, audioDoneAt, base])

  // ---------- telas ----------

  if (phase === 'loading' || !base) {
    return error ? <p className="error">{error}</p> : <div className="page-loading">Carregando...</div>
  }

  const previews = current?.side === 'a' ? previewRatings(current.row, base.configFor(current.row.deck_id), new Date()) : null
  const autoAvailable = deckConfig && (deckConfig.seconds_to_show_question > 0 || deckConfig.seconds_to_show_answer > 0)
  const currentKind = current ? (current.row.state === STATE_NEW ? 'new' : isIntradayLearning(current.row) ? 'learn' : 'review') : null

  const header = (
    <div className="anki-study-head">
      <button type="button" className="link-button" onClick={() => navigate('/anki')}>
        ← Baralhos
      </button>
      <strong className="anki-study-deck">{deck ? displayName(deck.nome) : ''}</strong>
      {phase === 'studying' && (
        <span className="anki-study-counts">
          <span className={`anki-count-new${currentKind === 'new' ? ' current' : ''}`}>{counts.new}</span>
          <span className={`anki-count-learn${currentKind === 'learn' ? ' current' : ''}`}>{counts.learn}</span>
          <span className={`anki-count-review${currentKind === 'review' ? ' current' : ''}`}>{counts.review}</span>
        </span>
      )}
    </div>
  )

  if (phase === 'overview') {
    const o = base.overview || { new: 0, learn: 0, review: 0 }
    const anything = o.new + o.learn + o.review > 0
    return (
      <div className="card anki-overview">
        {header}
        {error && <p className="error">{error}</p>}
        {deck && (
          <>
            {deck.descricao && <div className="anki-deck-desc">{descriptionText(deck.descricao)}</div>}
            <div className="anki-overview-counts">
              <div>
                <span>Novos</span>
                <strong className="anki-count-new">{o.new}</strong>
              </div>
              <div>
                <span>Aprendendo</span>
                <strong className="anki-count-learn">{o.learn}</strong>
              </div>
              <div>
                <span>A revisar</span>
                <strong className="anki-count-review">{o.review}</strong>
              </div>
            </div>
            {anything ? (
              <button type="button" className="anki-primary" onClick={startSession}>
                Estudar agora
              </button>
            ) : (
              <p className="anki-congrats">Parabéns! Você terminou esse baralho por hoje.</p>
            )}
            <div className="anki-overview-links">
              <Link to={`/anki/opcoes/${deckId}`}>Opções do baralho</Link>
              {settings.apply_all_parent_limits && ancestorIds(base.tree, deckId).length > 0 && <span>Limites do baralho pai também valem aqui.</span>}
            </div>
          </>
        )}
      </div>
    )
  }

  if (phase === 'waiting' || phase === 'done') {
    return (
      <div className="card anki-overview">
        {header}
        {info && <p className="info">{info}</p>}
        {phase === 'waiting' ? (
          <p className="anki-congrats">
            Os cartões em aprendizagem voltam em {fmtClock(Math.max(0, waitUntil - now))}. Pode esperar aqui ou voltar
            depois.
          </p>
        ) : (
          <p className="anki-congrats">Parabéns! Você terminou esse baralho por hoje.</p>
        )}
        <div className="anki-done-actions">
          {undoCount > 0 && (
            <button type="button" className="link-button" onClick={undoLast}>
              Desfazer última resposta
            </button>
          )}
          <button type="button" onClick={() => navigate('/anki')}>
            Voltar aos baralhos
          </button>
        </div>
      </div>
    )
  }

  const timerMs = current
    ? (deckConfig.stop_timer_on_answer && current.answeredAt ? current.answeredAt : now) - current.shownAt
    : 0
  const flag = FLAGS.find((f) => f.value === current?.row.flag)

  return (
    <div className="anki-study">
      {header}
      {error && <p className="error">{error}</p>}
      {info && <p className="info">{info}</p>}

      {current && (
        <div className="anki-card-wrap" style={flag ? { '--flag': flag.color } : undefined}>
          {flag && <span className="anki-flag-badge" title={`Bandeira ${flag.label}`} />}
          <CardFrame
            html={current.html}
            css={current.css}
            ord={current.row.ord}
            onMessage={onFrameMessage}
            playRequest={playRequest}
          />
        </div>
      )}

      <div className="anki-answer-bar">
        <div className="anki-bar-side">
          <button type="button" className="link-button" onClick={() => setEditing(true)}>
            Editar
          </button>
          {undoCount > 0 && (
            <button type="button" className="link-button" onClick={undoLast} title="Ctrl+Z">
              Desfazer
            </button>
          )}
        </div>

        {current?.side === 'q' ? (
          <button type="button" className="anki-show-answer" onClick={showAnswer}>
            Mostrar resposta
            {deckConfig.show_timer && <span className="anki-timer">{fmtClock(Math.min(timerMs, deckConfig.cap_answer_time_to_secs * 1000))}</span>}
          </button>
        ) : (
          <div className="anki-ratings">
            {RATINGS.map((r) => (
              <button key={r.value} type="button" className={`anki-rate anki-rate-${r.value}`} onClick={() => rate(r.value)}>
                <small>{previews && formatInterval(previews[r.value].card.due - Date.now())}</small>
                {r.label}
              </button>
            ))}
          </div>
        )}

        <div className="anki-bar-side anki-bar-right">
          {autoAvailable && (
            <button type="button" className={`link-button${autoAdvance ? ' active' : ''}`} onClick={() => setAutoAdvance((v) => !v)} title="Shift+A">
              {autoAdvance ? 'Auto: ligado' : 'Auto'}
            </button>
          )}
          <span className="anki-more">
            <button type="button" className="link-button" onClick={() => setMenuOpen((v) => !v)}>
              Mais
            </button>
            {menuOpen && (
              <span className="anki-menu anki-menu-up">
                <button type="button" onClick={() => buryCard(false)}>
                  Enterrar cartão <kbd>-</kbd>
                </button>
                <button type="button" onClick={() => buryCard(true)}>
                  Enterrar nota <kbd>=</kbd>
                </button>
                <button type="button" onClick={() => suspendCard(false)}>
                  Suspender cartão <kbd>@</kbd>
                </button>
                <button type="button" onClick={() => suspendCard(true)}>
                  Suspender nota <kbd>!</kbd>
                </button>
                <span className="anki-menu-flags">
                  {FLAGS.map((f) => (
                    <button
                      key={f.value}
                      type="button"
                      title={`Bandeira ${f.label} (Ctrl+${f.value})`}
                      style={{ background: f.color }}
                      className={current?.row.flag === f.value ? 'active' : ''}
                      onClick={() => setFlag(f.value)}
                    />
                  ))}
                </span>
                <button type="button" onClick={forgetCard}>
                  Esquecer (voltar a novo)
                </button>
                <button type="button" onClick={openCardInfo}>
                  Informações do cartão
                </button>
                <button type="button" onClick={() => navigate(`/anki/opcoes/${current?.row.deck_id || deckId}`)}>
                  Opções do baralho
                </button>
              </span>
            )}
          </span>
        </div>
      </div>

      <p className="anki-shortcuts">
        Atalhos: espaço mostra a resposta / responde Bom · 1-4 respondem · E edita · R repete o áudio · Ctrl+Z desfaz
      </p>

      {editing && current && (
        <Modal title="Editar nota" onClose={() => setEditing(false)}>
          <NoteEditor
            note={notes.current.get(current.row.note_id)}
            noteType={noteTypes.current.get(notes.current.get(current.row.note_id).note_type_id)}
            onSaved={handleNoteSaved}
            onCancel={() => setEditing(false)}
          />
        </Modal>
      )}

      {cardInfo && (
        <Modal title="Informações do cartão" onClose={() => setCardInfo(null)}>
          <CardInfo info={cardInfo} config={base.configFor(cardInfo.row.deck_id)} deckName={base.tree.byId.get(cardInfo.row.deck_id)?.nome} />
        </Modal>
      )}
    </div>
  )
}

const KIND_LABEL = ['Novo', 'Aprendendo', 'Revisão', 'Reaprendendo', 'Manual']

function CardInfo({ info, config, deckName }) {
  const { row, revlog } = info
  const date = (d) => (d ? new Date(d).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—')
  const r = retrievability(row, config, new Date())
  const items = [
    ['Baralho', deckName],
    ['Adicionado', date(row.created_at)],
    ['Primeira revisão', date(revlog.at(-1)?.review_at)],
    ['Última revisão', date(row.last_review)],
    ['Vence', row.state === STATE_NEW ? 'Novo' : date(row.due)],
    ['Intervalo', row.state === STATE_REVIEW ? `${row.scheduled_days} d` : '—'],
    ['Revisões', row.reps],
    ['Lapsos', row.lapses],
    ['Estabilidade', row.state === STATE_NEW ? '—' : `${row.stability.toFixed(1)} d`],
    ['Dificuldade', row.state === STATE_NEW ? '—' : `${Math.round(((row.difficulty - 1) / 9) * 100)}%`],
    ['Recuperabilidade', r == null ? '—' : `${Math.round(r * 100)}%`],
  ]
  return (
    <div className="anki-card-info">
      <dl>
        {items.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {revlog.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Tipo</th>
              <th>Resposta</th>
              <th>Intervalo</th>
              <th>Tempo</th>
            </tr>
          </thead>
          <tbody>
            {revlog.map((l, i) => (
              <tr key={i}>
                <td>{date(l.review_at)}</td>
                <td>{KIND_LABEL[l.kind]}</td>
                <td>{RATINGS.find((x) => x.value === l.rating)?.label || '—'}</td>
                <td>{l.scheduled_days ? `${l.scheduled_days} d` : '—'}</td>
                <td>{Math.round(l.duration_ms / 1000)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

// A descrição do baralho vem de arquivos importados: vira só texto (o
// DOMParser não executa scripts nem carrega nada).
function descriptionText(html) {
  const marked = String(html).replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n')
  return (new DOMParser().parseFromString(marked, 'text/html').body.textContent || '').trim()
}

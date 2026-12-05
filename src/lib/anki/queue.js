// Fila de estudo no estilo do agendador v3 do Anki: limites diários por
// baralho (valendo pra ele e pros sub-baralhos), enterrar irmãos e as ordens
// de exibição do preset do baralho clicado.

import { withDefaults } from './defaults.js'
import { STATE_NEW, STATE_REVIEW, isIntradayLearning, retrievability } from './scheduler.js'

// ---------- árvore de baralhos ----------

export function buildTree(decks) {
  const byId = new Map(decks.map((d) => [d.id, d]))
  const byName = new Map(decks.map((d) => [d.nome, d]))
  const parentOf = new Map()
  const children = new Map(decks.map((d) => [d.id, []]))
  for (const d of decks) {
    const parts = d.nome.split('::')
    const parent = parts.length > 1 ? byName.get(parts.slice(0, -1).join('::')) : null
    parentOf.set(d.id, parent ? parent.id : null)
    if (parent) children.get(parent.id).push(d.id)
  }
  const byNameOrder = (a, b) => byId.get(a).nome.localeCompare(byId.get(b).nome, 'pt-BR')
  for (const list of children.values()) list.sort(byNameOrder)
  const roots = decks.filter((d) => !parentOf.get(d.id)).map((d) => d.id).sort(byNameOrder)

  // Ordem "da árvore" (pré-ordem), usada nas ordenações "por baralho".
  const order = new Map()
  let i = 0
  const walk = (id) => {
    order.set(id, i++)
    children.get(id).forEach(walk)
  }
  roots.forEach(walk)

  return { byId, byName, parentOf, children, roots, order }
}

export function subtreeIds(tree, id) {
  const out = [id]
  for (const c of tree.children.get(id) || []) out.push(...subtreeIds(tree, c))
  return out
}

export function ancestorIds(tree, id) {
  const out = []
  let p = tree.parentOf.get(id)
  while (p) {
    out.push(p)
    p = tree.parentOf.get(p)
  }
  return out
}

export function displayName(nome) {
  return nome.split('::').pop()
}

// ---------- limites ----------

export function presetResolver(tree, presetsById, defaultPresetId) {
  return (deckId) => {
    const deck = tree.byId.get(deckId)
    const preset = presetsById.get(deck?.preset_id) || presetsById.get(defaultPresetId)
    return withDefaults(preset?.config)
  }
}

export function deckLimits(deck, config, today) {
  const o = deck?.overrides || {}
  const newLimit =
    o.new_today?.date === today ? o.new_today.limit : o.new_limit ?? config.new_per_day
  const reviewLimit =
    o.review_today?.date === today ? o.review_today.limit : o.review_limit ?? config.reviews_per_day
  return { newLimit: Number(newLimit) || 0, reviewLimit: Number(reviewLimit) || 0 }
}

// Quanto ainda cabe hoje em cada baralho, descontando o que já foi estudado
// nele e nos sub-baralhos. studied: Map(deckId → { new, review }).
export function remainingLimits(tree, configFor, studied, settings, today) {
  const rem = new Map()
  for (const id of tree.byId.keys()) {
    let sn = 0
    let sr = 0
    for (const s of subtreeIds(tree, id)) {
      sn += studied.get(s)?.new || 0
      sr += studied.get(s)?.review || 0
    }
    const { newLimit, reviewLimit } = deckLimits(tree.byId.get(id), configFor(id), today)
    const review = Math.max(0, reviewLimit - sr - (settings.new_ignore_review_limit ? 0 : sn))
    rem.set(id, { new: Math.max(0, newLimit - sn), review })
  }
  return rem
}

// Contagens da lista de baralhos (Novos / Aprendendo / A revisar).
// raw: Map(deckId → { new, learn, review }) sem limites aplicados.
export function deckCounts(tree, raw, rem, settings) {
  const res = new Map()
  const visit = (id) => {
    const own = raw.get(id) || {}
    let n = own.new || 0
    let l = own.learn || 0
    let r = own.review || 0
    for (const c of tree.children.get(id)) {
      const cr = visit(c)
      n += cr.new
      l += cr.learn
      r += cr.review
    }
    const lim = rem.get(id)
    r = Math.min(r, lim.review)
    n = Math.min(n, lim.new, settings.new_ignore_review_limit ? Infinity : Math.max(0, lim.review - r))
    const out = { new: n, learn: l, review: r }
    res.set(id, out)
    return out
  }
  tree.roots.forEach(visit)
  if (settings.apply_all_parent_limits) {
    const capDown = (id, capNew, capRev) => {
      const c = res.get(id)
      c.new = Math.min(c.new, capNew)
      c.review = Math.min(c.review, capRev)
      for (const ch of tree.children.get(id)) capDown(ch, c.new, c.review)
    }
    tree.roots.forEach((id) => capDown(id, Infinity, Infinity))
  }
  return res
}

// ---------- aleatório com semente (mesma ordem o dia todo) ----------

function seededRandom(seedText) {
  let h = 2166136261
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 16777619)
  return () => {
    h += 0x6d2b79f5
    let t = h
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(list, rand) {
  const a = [...list]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function randomNoteOrder(cards, rand) {
  const notes = new Map()
  for (const c of cards) notes.set(c.note_id, rand())
  return notes
}

// ---------- ordenações (enums iguais aos do Anki) ----------

function gatherNew(cards, priority, tree, rand) {
  const byPos = (a, b) => a.position - b.position
  const deckOrder = (c) => tree.order.get(c.deck_id) ?? 0
  switch (priority) {
    case 1: // posição mais baixa
      return [...cards].sort(byPos)
    case 2: // posição mais alta
      return [...cards].sort((a, b) => b.position - a.position)
    case 3: {
      // notas aleatórias
      const r = randomNoteOrder(cards, rand)
      return [...cards].sort((a, b) => r.get(a.note_id) - r.get(b.note_id) || a.ord - b.ord)
    }
    case 4: // cartões aleatórios
      return shuffle(cards, rand)
    case 5: {
      // baralho, depois notas aleatórias
      const r = randomNoteOrder(cards, rand)
      return [...cards].sort(
        (a, b) => deckOrder(a) - deckOrder(b) || r.get(a.note_id) - r.get(b.note_id) || a.ord - b.ord
      )
    }
    default: // baralho
      return [...cards].sort((a, b) => deckOrder(a) - deckOrder(b) || byPos(a, b))
  }
}

function sortNew(cards, order, rand) {
  switch (order) {
    case 1: // na ordem em que foram reunidos
      return cards
    case 2: {
      // tipo de cartão, depois aleatório
      const r = new Map(cards.map((c) => [c.id, rand()]))
      return [...cards].sort((a, b) => a.ord - b.ord || r.get(a.id) - r.get(b.id))
    }
    case 3: {
      // nota aleatória, depois tipo de cartão
      const r = randomNoteOrder(cards, rand)
      return [...cards].sort((a, b) => r.get(a.note_id) - r.get(b.note_id) || a.ord - b.ord)
    }
    case 4: // cartão aleatório
      return shuffle(cards, rand)
    default: {
      // tipo de cartão, depois ordem reunida
      const idx = new Map(cards.map((c, i) => [c.id, i]))
      return [...cards].sort((a, b) => a.ord - b.ord || idx.get(a.id) - idx.get(b.id))
    }
  }
}

function sortReviews(cards, order, ctx) {
  const { tree, day, configFor, now, rand } = ctx
  const dayKey = (c) => Math.floor((new Date(c.due).getTime() - day.start.getTime()) / 86400000)
  const deckOrder = (c) => tree.order.get(c.deck_id) ?? 0
  const r = new Map(cards.map((c) => [c.id, rand()]))
  const tie = (a, b) => r.get(a.id) - r.get(b.id)
  const R = (c) => retrievability(c, configFor(c.deck_id), now) ?? 1
  const created = (c) => new Date(c.created_at).getTime()
  switch (order) {
    case 1:
      return [...cards].sort((a, b) => dayKey(a) - dayKey(b) || deckOrder(a) - deckOrder(b) || tie(a, b))
    case 2:
      return [...cards].sort((a, b) => deckOrder(a) - deckOrder(b) || dayKey(a) - dayKey(b) || tie(a, b))
    case 3:
      return [...cards].sort((a, b) => a.scheduled_days - b.scheduled_days || tie(a, b))
    case 4:
      return [...cards].sort((a, b) => b.scheduled_days - a.scheduled_days || tie(a, b))
    case 5: // "facilidade crescente" = mais difíceis primeiro no FSRS
      return [...cards].sort((a, b) => b.difficulty - a.difficulty || tie(a, b))
    case 6:
      return [...cards].sort((a, b) => a.difficulty - b.difficulty || tie(a, b))
    case 7:
      return [...cards].sort((a, b) => R(a) - R(b) || tie(a, b))
    case 8:
      return shuffle(cards, rand)
    case 9:
      return [...cards].sort((a, b) => created(a) - created(b) || a.ord - b.ord)
    case 10:
      return [...cards].sort((a, b) => created(b) - created(a) || a.ord - b.ord)
    case 11:
      return [...cards].sort((a, b) => R(b) - R(a) || tie(a, b))
    case 12: {
      const overdue = (c) => (now.getTime() - new Date(c.due).getTime()) / 86400000 / Math.max(1, c.scheduled_days)
      return [...cards].sort((a, b) => overdue(b) - overdue(a) || tie(a, b))
    }
    default:
      return [...cards].sort((a, b) => dayKey(a) - dayKey(b) || tie(a, b))
  }
}

// Espalha "extra" no meio de "base" em intervalos iguais.
function interleave(base, extra) {
  if (!extra.length) return base
  if (!base.length) return extra
  const out = []
  const step = (base.length + extra.length) / extra.length
  let next = step / 2
  let bi = 0
  let ei = 0
  for (let pos = 0; pos < base.length + extra.length; pos++) {
    if (ei < extra.length && pos >= Math.floor(next)) {
      out.push(extra[ei++])
      next += step
    } else if (bi < base.length) {
      out.push(base[bi++])
    } else {
      out.push(extra[ei++])
    }
  }
  return out
}

function mix(base, extra, mode) {
  if (mode === 1) return [...base, ...extra] // depois
  if (mode === 2) return [...extra, ...base] // antes
  return interleave(base, extra) // misturado
}

// ---------- fila da sessão ----------

// cards: cartões do baralho clicado e sub-baralhos (não suspensos), com
// state, due, position etc. Devolve a fila principal (revisões, aprendizado
// entre dias e novos, já limitados e ordenados) e a de aprendizado do dia.
export function buildSessionQueue({ deckId, tree, configFor, settings, rem, cards, now, day }) {
  const selected = configFor(deckId)
  const rand = seededRandom(`${day.today}:${deckId}`)
  const ctx = { tree, day, configFor, now, rand }
  const remaining = new Map([...rem].map(([k, v]) => [k, { ...v }]))
  const limitPath = (cardDeckId) => {
    const path = [cardDeckId]
    if (cardDeckId !== deckId) {
      for (const a of ancestorIds(tree, cardDeckId)) {
        path.push(a)
        if (a === deckId) break
      }
    }
    if (settings.apply_all_parent_limits) path.push(...ancestorIds(tree, deckId))
    return path.filter((id) => remaining.has(id))
  }

  const inDeck = new Set(subtreeIds(tree, deckId))
  const visible = cards.filter(
    (c) => inDeck.has(c.deck_id) && !c.suspended && !(c.buried_until && c.buried_until >= day.today)
  )
  const learning = visible
    .filter((c) => isIntradayLearning(c) && new Date(c.due) < day.end)
    .sort((a, b) => new Date(a.due) - new Date(b.due))
  const interday = visible.filter(
    (c) => (c.state === 1 || c.state === 3) && !isIntradayLearning(c) && new Date(c.due) < day.end
  )
  const reviews = visible.filter((c) => c.state === STATE_REVIEW && new Date(c.due) < day.end)
  const news = visible.filter((c) => c.state === STATE_NEW)

  const takenNotes = new Set(learning.map((c) => c.note_id))
  const takeReview = (c, buryKey) => {
    if (configFor(c.deck_id)[buryKey] && takenNotes.has(c.note_id)) return false
    const path = limitPath(c.deck_id)
    if (!path.every((id) => remaining.get(id).review > 0)) return false
    path.forEach((id) => remaining.get(id).review--)
    takenNotes.add(c.note_id)
    return true
  }

  const interdayTaken = interday
    .sort((a, b) => new Date(a.due) - new Date(b.due))
    .filter((c) => takeReview(c, 'bury_interday_learning'))
  const reviewsTaken = sortReviews(reviews, selected.review_order, ctx).filter((c) =>
    takeReview(c, 'bury_reviews')
  )

  const newTaken = []
  for (const c of gatherNew(news, selected.new_card_gather_priority, tree, rand)) {
    if (configFor(c.deck_id).bury_new && takenNotes.has(c.note_id)) continue
    const path = limitPath(c.deck_id)
    const reviewOk = settings.new_ignore_review_limit || path.every((id) => remaining.get(id).review > 0)
    if (!reviewOk || !path.every((id) => remaining.get(id).new > 0)) continue
    path.forEach((id) => {
      remaining.get(id).new--
      if (!settings.new_ignore_review_limit) remaining.get(id).review--
    })
    takenNotes.add(c.note_id)
    newTaken.push(c)
  }

  const reviewPart = mix(reviewsTaken, interdayTaken, selected.interday_learning_mix)
  const main = mix(reviewPart, sortNew(newTaken, selected.new_card_sort_order, rand), selected.new_mix)
  return { main, learning }
}

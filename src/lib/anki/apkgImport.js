// Grava no Supabase o que parseApkg leu. Reimportar o mesmo baralho não
// duplica nada: notas são casadas pelo guid (atualizadas se a do arquivo for
// mais nova, mantendo o progresso daqui), tipos de nota e presets pelo id do
// Anki, baralhos pelo nome e mídia pelo conteúdo (sha1). Se um arquivo de
// mídia tem o mesmo nome de outro já guardado mas conteúdo diferente, ele é
// renomeado e as notas do arquivo apontam pro nome novo — igual ao Anki.

import { createEmptyCard } from 'ts-fsrs'
import { readMedia } from './apkgParse.js'
import { chunk, fetchAll, insertInBatches } from './data.js'
import { withDefaults } from './defaults.js'
import { MEDIA_BUCKET, mimeFor, storagePath } from './media.js'
import { ankiDay, schedulerFor } from './scheduler.js'

const DAY_MS = 86400000
const MEDIA_CONCURRENCY = 6

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function renameMediaInField(text, renames) {
  let out = text
  for (const [from, to] of renames) {
    out = out.replace(new RegExp(`\\[sound:${escapeRe(from)}\\]`, 'g'), `[sound:${to}]`)
    out = out.replace(new RegExp(`(\\bsrc\\s*=\\s*["']?)${escapeRe(from)}(?=["'\\s>])`, 'gi'), `$1${to}`)
  }
  return out
}

async function uploadMedia({ parsed, supabase, userId, progress }) {
  const entries = parsed.media.filter((m) => m.name)
  const existing = new Map()
  for (const part of chunk(entries.map((e) => e.name), 200)) {
    const { data, error } = await supabase.from('anki_media').select('nome, path').in('nome', part)
    if (error) throw error
    for (const r of data) existing.set(r.nome, r.path)
  }

  const renames = new Map()
  const pendingRows = []
  const uploadedPaths = new Set()
  let done = 0
  let uploaded = 0
  let skipped = 0
  let failed = 0

  const flushRows = async (force) => {
    if (!pendingRows.length || (!force && pendingRows.length < 50)) return
    const rows = pendingRows.splice(0, pendingRows.length)
    const { error } = await supabase.from('anki_media').upsert(rows, { onConflict: 'user_id,nome' })
    if (error) throw error
  }

  const queue = [...entries]
  const worker = async () => {
    while (queue.length) {
      const entry = queue.shift()
      try {
        const content = await readMedia(parsed.zip, entry)
        if (!content) {
          failed++
          continue
        }
        const path = storagePath(userId, content.sha1, entry.name)
        let name = entry.name
        const already = existing.get(name)
        if (already === path) {
          skipped++
          continue
        }
        if (already) {
          const dot = name.lastIndexOf('.')
          name = dot > 0 ? `${name.slice(0, dot)}_${content.sha1.slice(0, 8)}${name.slice(dot)}` : `${name}_${content.sha1.slice(0, 8)}`
          renames.set(entry.name, name)
        }
        if (!uploadedPaths.has(path)) {
          uploadedPaths.add(path)
          const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, new Blob([content.bytes], { type: mimeFor(name) }), {
            contentType: mimeFor(name),
            upsert: true,
            cacheControl: '31536000',
          })
          if (error) throw error
          uploaded++
        }
        pendingRows.push({ user_id: userId, nome: name, path, size: content.bytes.length })
        existing.set(name, path)
        await flushRows(false)
      } catch (err) {
        failed++
        console.error('Falha ao enviar mídia', entry.name, err)
      } finally {
        done++
        progress('media', done, entries.length)
      }
    }
  }
  await Promise.all(Array.from({ length: MEDIA_CONCURRENCY }, worker))
  await flushRows(true)
  return { renames, uploaded, skipped, failed }
}

// ---------- agendamento: do formato do Anki pro FSRS ----------

function difficultyFromEase(factor) {
  if (!factor) return 5
  const ease = factor / 1000
  return clamp(10 - ((ease - 1.3) / (3.0 - 1.3)) * 9, 1, 10)
}

function convertCard(c, ctx) {
  const { crt, now, today, revlogByCard, configForDeckAnki } = ctx
  const state = [0, 1, 2, 3][c.type] ?? 0
  const base = {
    state,
    reps: c.reps || 0,
    lapses: c.lapses || 0,
    flag: (c.flags || 0) & 7,
    suspended: c.queue === -1,
    buried_until: c.queue === -2 || c.queue === -3 ? today : null,
  }
  if (state === 0) {
    return { ...base, due: now.toISOString(), stability: 0, difficulty: 0, scheduled_days: 0, learning_steps: 0, last_review: null }
  }

  // Aprendizado do dia: due em segundos desde 1970. Revisão e aprendizado
  // entre dias: due em dias contados a partir da criação da coleção.
  const due = c.queue === 1 || c.due > 1e9 ? new Date(c.due * 1000) : new Date((crt + c.due * 86400) * 1000)
  const logs = revlogByCard.get(c.ankiId) || []
  let lastReview = c.data?.lrt ? new Date(c.data.lrt * 1000) : null
  if (!lastReview && logs.length) lastReview = new Date(Math.max(...logs.map((l) => l.ankiId)))
  if (!lastReview) lastReview = new Date(due.getTime() - Math.max(0, c.ivl) * DAY_MS)

  let stability = c.data?.s
  let difficulty = c.data?.d
  const config = configForDeckAnki(c.deckAnkiId)
  if (stability == null || difficulty == null) {
    const history = logs
      .filter((l) => l.ease >= 1 && l.ease <= 4)
      .sort((a, b) => a.ankiId - b.ankiId)
      .map((l) => ({ rating: l.ease, review: new Date(l.ankiId) }))
    if (history.length) {
      try {
        const res = schedulerFor(config).reschedule(createEmptyCard(history[0].review), history, {
          update_memory_state: true,
          skipManual: true,
          now,
        })
        const last = res.collections.at(-1)?.card
        if (last?.stability > 0) {
          stability = last.stability
          difficulty = last.difficulty
        }
      } catch (err) {
        console.warn('Não deu pra recalcular a memória do cartão', c.ankiId, err)
      }
    }
  }
  if (stability == null || !(stability > 0)) stability = state === 2 ? Math.max(c.ivl, 0.5) : 2.3
  if (difficulty == null || !(difficulty > 0)) difficulty = difficultyFromEase(c.factor)

  let learningSteps = 0
  if (state === 1 || state === 3) {
    const steps = state === 1 ? config.learn_steps : config.relearn_steps
    learningSteps = Math.max(0, (steps?.length || 0) - ((c.left || 0) % 1000))
  }

  return {
    ...base,
    due: due.toISOString(),
    stability,
    difficulty,
    scheduled_days: state === 2 ? Math.max(0, c.ivl) : Math.max(0, Math.floor((due - lastReview) / DAY_MS)),
    learning_steps: learningSteps,
    last_review: lastReview.toISOString(),
  }
}

// ---------- entrada principal ----------

export async function importApkg({ parsed, supabase, userId, defaultPresetId, nextDayStartsAt, onProgress }) {
  const progress = (phase, done, total) => onProgress?.({ phase, done, total })
  const now = new Date()
  const { today } = ankiDay(now, nextDayStartsAt)

  const decksByAnki = new Map(parsed.decks.map((d) => [d.ankiId, d]))
  const presetsByAnki = new Map(parsed.presets.map((p) => [p.ankiId, p]))
  const notesByAnki = new Map(parsed.notes.map((n) => [n.ankiId, n]))
  const cards = parsed.cards.filter((c) => notesByAnki.has(c.noteAnkiId))
  const usedNoteIds = new Set(cards.map((c) => c.noteAnkiId))
  const notes = parsed.notes.filter((n) => usedNoteIds.has(n.ankiId))
  const usedTypeIds = new Set(notes.map((n) => n.noteTypeAnkiId))
  const noteTypes = parsed.noteTypes.filter((t) => usedTypeIds.has(t.ankiId))
  const deckNameForAnki = (id) => decksByAnki.get(id)?.nome || 'Importado'

  // 1. Mídia
  progress('media', 0, parsed.media.length)
  const media = await uploadMedia({ parsed, supabase, userId, progress })

  // 2. Presets e baralhos
  progress('decks', 0, 1)
  const [{ data: existingDecks, error: dErr }, { data: existingPresets, error: pErr }] = await Promise.all([
    supabase.from('anki_decks').select('id, nome, preset_id'),
    supabase.from('anki_presets').select('id, anki_id, config'),
  ])
  if (dErr) throw dErr
  if (pErr) throw pErr
  const deckByName = new Map(existingDecks.map((d) => [d.nome, d]))
  const presetByAnki = new Map(existingPresets.filter((p) => p.anki_id).map((p) => [Number(p.anki_id), p]))

  const presetIdFor = async (ankiPresetId) => {
    const src = presetsByAnki.get(ankiPresetId)
    if (!src) return defaultPresetId
    if (presetByAnki.has(ankiPresetId)) return presetByAnki.get(ankiPresetId).id
    const { data, error } = await supabase
      .from('anki_presets')
      .insert({ user_id: userId, nome: src.nome, config: src.config, anki_id: ankiPresetId })
      .select('id, anki_id, config')
      .single()
    if (error) throw error
    presetByAnki.set(ankiPresetId, data)
    return data.id
  }

  const wantedNames = new Set()
  for (const c of cards) {
    const parts = deckNameForAnki(c.deckAnkiId).split('::')
    for (let i = 1; i <= parts.length; i++) wantedNames.add(parts.slice(0, i).join('::'))
  }
  const deckByAnkiName = new Map(parsed.decks.map((d) => [d.nome, d]))
  const newDeckNames = [...wantedNames].filter((n) => !deckByName.has(n)).sort((a, b) => a.split('::').length - b.split('::').length)
  for (const nome of newDeckNames) {
    const src = deckByAnkiName.get(nome)
    const presetId = src?.presetAnkiId != null ? await presetIdFor(src.presetAnkiId) : defaultPresetId
    const overrides = {}
    if (src?.overrides?.new_limit != null) overrides.new_limit = src.overrides.new_limit
    if (src?.overrides?.review_limit != null) overrides.review_limit = src.overrides.review_limit
    const { data, error } = await supabase
      .from('anki_decks')
      .insert({ user_id: userId, nome, preset_id: presetId, descricao: src?.descricao || null, overrides, anki_id: src?.ankiId ?? null })
      .select('id, nome, preset_id')
      .single()
    if (error) throw error
    deckByName.set(nome, data)
  }
  progress('decks', 1, 1)

  const presetConfigById = new Map(
    [...presetByAnki.values(), ...existingPresets].map((p) => [p.id, withDefaults(p.config)])
  )
  const configForDeckAnki = (ankiDeckId) => {
    const deck = deckByName.get(deckNameForAnki(ankiDeckId))
    return presetConfigById.get(deck?.preset_id) || withDefaults({})
  }

  // 3. Tipos de nota
  progress('noteTypes', 0, noteTypes.length)
  const { data: existingTypes, error: tErr } = await supabase.from('anki_note_types').select('id, anki_id')
  if (tErr) throw tErr
  const typeByAnki = new Map(existingTypes.filter((t) => t.anki_id).map((t) => [Number(t.anki_id), t.id]))
  for (const t of noteTypes) {
    const row = {
      nome: t.nome,
      kind: t.kind,
      fields: t.fields,
      templates: t.templates,
      css: t.css,
      sort_field: t.sortField,
      updated_at: now.toISOString(),
    }
    if (typeByAnki.has(t.ankiId)) {
      const { error } = await supabase.from('anki_note_types').update(row).eq('id', typeByAnki.get(t.ankiId))
      if (error) throw error
    } else {
      const { data, error } = await supabase
        .from('anki_note_types')
        .insert({ ...row, user_id: userId, anki_id: t.ankiId })
        .select('id')
        .single()
      if (error) throw error
      typeByAnki.set(t.ankiId, data.id)
    }
  }
  progress('noteTypes', noteTypes.length, noteTypes.length)

  // 4. Notas
  progress('notes', 0, notes.length)
  const existingNotes = new Map()
  for (const part of chunk(notes.map((n) => n.guid), 150)) {
    const { data, error } = await supabase.from('anki_notes').select('id, guid, updated_at').in('guid', part)
    if (error) throw error
    for (const r of data) existingNotes.set(r.guid, r)
  }
  const noteIdByAnki = new Map()
  const noteRows = []
  const updates = []
  for (const n of notes) {
    const fields = media.renames.size ? n.fields.map((f) => renameMediaInField(f, media.renames)) : n.fields
    const existing = existingNotes.get(n.guid)
    if (existing) {
      noteIdByAnki.set(n.ankiId, existing.id)
      if (n.mod * 1000 > new Date(existing.updated_at).getTime()) {
        updates.push({ id: existing.id, fields, tags: n.tags, note_type_id: typeByAnki.get(n.noteTypeAnkiId) })
      }
    } else {
      const id = crypto.randomUUID()
      noteIdByAnki.set(n.ankiId, id)
      noteRows.push({
        id,
        user_id: userId,
        note_type_id: typeByAnki.get(n.noteTypeAnkiId),
        guid: n.guid,
        fields,
        tags: n.tags,
        anki_id: n.ankiId,
        created_at: new Date(n.ankiId).toISOString(),
        updated_at: new Date(n.mod * 1000).toISOString(),
      })
    }
  }
  await insertInBatches(supabase, 'anki_notes', noteRows, { onProgress: (d) => progress('notes', d, notes.length) })
  for (const u of updates) {
    const { error } = await supabase
      .from('anki_notes')
      .update({ fields: u.fields, tags: u.tags, note_type_id: u.note_type_id, updated_at: now.toISOString() })
      .eq('id', u.id)
    if (error) throw error
  }
  progress('notes', notes.length, notes.length)

  // 5. Cartões (os que já existem aqui ficam com o progresso daqui)
  progress('cards', 0, cards.length)
  const existingCardKeys = new Set()
  const existingNoteIds = [...existingNotes.values()].map((r) => r.id)
  for (const part of chunk(existingNoteIds, 150)) {
    const rows = await fetchAll(() => supabase.from('anki_cards').select('id, note_id, ord').in('note_id', part).order('id'))
    for (const r of rows) existingCardKeys.add(`${r.note_id}:${r.ord}`)
  }
  const { data: maxPos } = await supabase.from('anki_cards').select('position').order('position', { ascending: false }).limit(1)
  let nextPosition = (maxPos?.[0]?.position ?? -1) + 1

  const revlogByCard = new Map()
  for (const r of parsed.revlog) {
    if (!revlogByCard.has(r.cardAnkiId)) revlogByCard.set(r.cardAnkiId, [])
    revlogByCard.get(r.cardAnkiId).push(r)
  }
  const ctx = { crt: parsed.crt, now, today, revlogByCard, configForDeckAnki }

  // Novos na ordem do Anki (posição, depois ordem de criação).
  const ordered = [
    ...cards.filter((c) => c.type === 0).sort((a, b) => a.due - b.due || a.ankiId - b.ankiId),
    ...cards.filter((c) => c.type !== 0),
  ]
  const cardIdByAnki = new Map()
  const deckIdByAnki = new Map()
  const cardRows = []
  for (const c of ordered) {
    const noteId = noteIdByAnki.get(c.noteAnkiId)
    if (!noteId || existingCardKeys.has(`${noteId}:${c.ord}`)) continue
    const deckId = deckByName.get(deckNameForAnki(c.deckAnkiId)).id
    const id = crypto.randomUUID()
    cardIdByAnki.set(c.ankiId, id)
    deckIdByAnki.set(c.ankiId, deckId)
    cardRows.push({
      id,
      user_id: userId,
      note_id: noteId,
      deck_id: deckId,
      ord: c.ord,
      position: c.type === 0 ? nextPosition++ : 0,
      anki_id: c.ankiId,
      created_at: new Date(c.ankiId).toISOString(),
      ...convertCard(c, ctx),
    })
  }
  await insertInBatches(supabase, 'anki_cards', cardRows, {
    onConflict: 'note_id,ord',
    ignoreDuplicates: true,
    onProgress: (d) => progress('cards', d, cardRows.length),
  })
  progress('cards', cards.length, cards.length)

  // 6. Histórico de revisões (só dos cartões que entraram agora)
  const revRows = []
  for (const [ankiCardId, logs] of revlogByCard) {
    const cardId = cardIdByAnki.get(ankiCardId)
    if (!cardId) continue
    const sorted = [...logs].sort((a, b) => a.ankiId - b.ankiId)
    sorted.forEach((l, i) => {
      const kind = l.type === 4 ? 4 : i === 0 && l.type === 0 ? 0 : { 0: 1, 1: 2, 2: 3, 3: 2 }[l.type] ?? 2
      revRows.push({
        user_id: userId,
        card_id: cardId,
        deck_id: deckIdByAnki.get(ankiCardId),
        rating: l.type === 4 ? 0 : clamp(l.ease, 0, 4),
        kind,
        review_at: new Date(l.ankiId).toISOString(),
        duration_ms: Math.max(0, Math.min(l.time || 0, 2147483647)),
        scheduled_days: Math.max(0, l.ivl || 0),
        anki_id: l.ankiId,
      })
    })
  }
  progress('revlog', 0, revRows.length)
  await insertInBatches(supabase, 'anki_revlog', revRows, {
    size: 1000,
    onConflict: 'card_id,anki_id',
    ignoreDuplicates: true,
    onProgress: (d) => progress('revlog', d, revRows.length),
  })

  return {
    decks: [...wantedNames],
    newDecks: newDeckNames.length,
    notesNew: noteRows.length,
    notesUpdated: updates.length,
    cardsNew: cardRows.length,
    revlog: revRows.length,
    mediaUploaded: media.uploaded,
    mediaSkipped: media.skipped,
    mediaFailed: media.failed,
    mediaRenamed: media.renames.size,
  }
}

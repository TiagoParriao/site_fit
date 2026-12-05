// Acesso ao Supabase pro Anki: leitura paginada (a API devolve no máximo
// 1000 linhas por vez), configuração inicial e as consultas da tela de
// baralhos.

import { DEFAULT_SETTINGS, STOCK_NOTE_TYPES } from './defaults.js'
import { cardOrdsFor } from './render.js'

const PAGE = 1000

// A query precisa ter .order() estável pras páginas não se sobreporem.
// Depois da primeira página cheia, busca as próximas 4 de uma vez (cada ida
// ao Supabase custa uns 300 ms).
export async function fetchAll(buildQuery) {
  const page = async (from) => {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1)
    if (error) throw error
    return data
  }
  const all = await page(0)
  if (all.length < PAGE) return all
  for (let from = PAGE; ; from += PAGE * 4) {
    const pages = await Promise.all([0, 1, 2, 3].map((i) => page(from + i * PAGE)))
    for (const data of pages) {
      all.push(...data)
      if (data.length < PAGE) return all
    }
  }
}

export const parseTags = (text) => [...new Set(text.split(/\s+/).map((t) => t.trim()).filter(Boolean))]

export function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

// Insere em lotes; com onConflict vira upsert.
export async function insertInBatches(supabase, table, rows, { size = 400, onConflict, ignoreDuplicates, onProgress } = {}) {
  let done = 0
  for (const part of chunk(rows, size)) {
    const query = onConflict
      ? supabase.from(table).upsert(part, { onConflict, ignoreDuplicates: Boolean(ignoreDuplicates) })
      : supabase.from(table).insert(part)
    const { error } = await query
    if (error) throw error
    done += part.length
    onProgress?.(done, rows.length)
  }
}

const basePromises = new Map()

// Garante a linha de configurações, o preset "Padrão" e os tipos de nota de
// fábrica. Uma promessa por usuário evita criar em dobro quando o React monta
// o componente duas vezes.
export function ensureAnkiBase(supabase, userId) {
  if (!basePromises.has(userId)) {
    const p = (async () => {
      let { data: settingsRow } = await supabase.from('anki_settings').select('*').eq('user_id', userId).maybeSingle()
      const config = { ...DEFAULT_SETTINGS, ...(settingsRow?.config || {}) }

      const { data: presets, error: pErr } = await supabase.from('anki_presets').select('id').eq('user_id', userId)
      if (pErr) throw pErr
      if (!config.default_preset_id || !presets.some((p) => p.id === config.default_preset_id)) {
        const { data: created, error } = await supabase
          .from('anki_presets')
          .insert({ user_id: userId, nome: 'Padrão', config: {} })
          .select('id')
          .single()
        if (error) throw error
        config.default_preset_id = created.id
      }
      const { error: sErr } = await supabase.from('anki_settings').upsert({ user_id: userId, config })
      if (sErr) throw sErr

      const { count } = await supabase
        .from('anki_note_types')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
      if (!count) {
        const { error } = await supabase
          .from('anki_note_types')
          .insert(STOCK_NOTE_TYPES.map((t) => ({ ...t, user_id: userId })))
        if (error) throw error
      }
      return config
    })()
    p.catch(() => basePromises.delete(userId))
    basePromises.set(userId, p)
  }
  return basePromises.get(userId)
}

export async function saveSettings(supabase, userId, config) {
  const { error } = await supabase.from('anki_settings').upsert({ user_id: userId, config })
  if (error) throw error
}

export async function loadDecksAndPresets(supabase) {
  const [decksRes, presetsRes] = await Promise.all([
    supabase.from('anki_decks').select('*').order('nome'),
    supabase.from('anki_presets').select('*').order('created_at'),
  ])
  if (decksRes.error) throw decksRes.error
  if (presetsRes.error) throw presetsRes.error
  return { decks: decksRes.data, presets: presetsRes.data }
}

export async function loadRawCounts(supabase, day) {
  const [countsRes, studiedRes] = await Promise.all([
    supabase.rpc('anki_deck_counts', { p_day_end: day.end.toISOString(), p_today: day.today }),
    supabase.rpc('anki_studied_today', { p_day_start: day.start.toISOString() }),
  ])
  if (countsRes.error) throw countsRes.error
  if (studiedRes.error) throw studiedRes.error
  const raw = new Map(
    countsRes.data.map((r) => [r.deck_id, { new: Number(r.new_count), learn: Number(r.learn_count), review: Number(r.review_count) }])
  )
  const studied = new Map(
    studiedRes.data.map((r) => [r.deck_id, { new: Number(r.new_studied), review: Number(r.review_studied) }])
  )
  return { raw, studied }
}

// Cria um baralho (e os pais que faltarem, pelo nome "Pai::Filho").
export async function createDeckPath(supabase, userId, fullName, presetId, existingByName) {
  const parts = fullName.split('::').map((p) => p.trim()).filter(Boolean)
  let created = null
  for (let i = 1; i <= parts.length; i++) {
    const nome = parts.slice(0, i).join('::')
    if (existingByName.has(nome)) continue
    const { data, error } = await supabase
      .from('anki_decks')
      .insert({ user_id: userId, nome, preset_id: presetId })
      .select('*')
      .single()
    if (error) throw error
    existingByName.set(nome, data)
    created = data
  }
  return created || existingByName.get(parts.join('::'))
}

// Cria os cartões que a nota deveria ter e ainda não tem (nota nova, cloze
// novo, inverso opcional preenchido...). Nunca apaga cartão, igual ao Anki.
// randomInsert: preset com "ordem de inserção aleatória".
export async function addMissingCards(supabase, userId, note, noteType, deckId, randomInsert) {
  const ords = cardOrdsFor(noteType, note.fields)
  const { data: existing, error } = await supabase.from('anki_cards').select('ord').eq('note_id', note.id)
  if (error) throw error
  const have = new Set(existing.map((c) => c.ord))
  const missing = ords.filter((o) => !have.has(o))
  if (!missing.length) return 0
  const { data: top } = await supabase.from('anki_cards').select('position').order('position', { ascending: false }).limit(1)
  const max = top?.[0]?.position ?? -1
  const position = randomInsert ? Math.floor(Math.random() * (max + 2)) : max + 1
  const now = new Date().toISOString()
  const { error: insErr } = await supabase.from('anki_cards').insert(
    missing.map((ord) => ({ user_id: userId, note_id: note.id, deck_id: deckId, ord, state: 0, due: now, position }))
  )
  if (insErr) throw insErr
  return missing.length
}

export const CARD_COLUMNS =
  'id, note_id, deck_id, ord, state, due, stability, difficulty, scheduled_days, learning_steps, reps, lapses, last_review, position, suspended, buried_until, flag, created_at'

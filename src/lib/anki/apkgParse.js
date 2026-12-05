// Lê um .apkg/.colpkg do Anki (zip) e devolve uma estrutura neutra com
// presets, baralhos, tipos de nota, notas, cartões, histórico e a lista de
// mídias (conteúdo lido sob demanda). Suporta os três formatos:
//   collection.anki2   (esquema 11, JSON na tabela col)
//   collection.anki21  (esquema 11)
//   collection.anki21b (esquema 18, zstd + protobuf) — padrão do Anki atual
// Números de campo do protobuf conferidos em proto/anki/*.proto do Anki.

import JSZip from 'jszip'
import { decompress } from 'fzstd'
import {
  decodeMessage,
  pbBool,
  pbBytes,
  pbFloat,
  pbFloats,
  pbMessage,
  pbMessages,
  pbString,
  pbUint,
} from './protobuf.js'

const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd]

const isZstd = (b) => b.length >= 4 && ZSTD_MAGIC.every((v, i) => b[i] === v)
const unzstd = (b) => (isZstd(b) ? decompress(b) : b)
const round = (x, d = 3) => (x === undefined ? undefined : Math.round(x * 10 ** d) / 10 ** d)
const roundAll = (arr, d) => arr.map((x) => round(x, d))

function openDb(SQL, bytes) {
  let db = new SQL.Database(bytes)
  // O Anki marca algumas colunas com a collation "unicase", que só existe
  // dentro dele; sem ela o SQLite recusa até um SELECT simples. Tirar a
  // collation do schema em memória não muda nenhum dado.
  const hasUnicase = db.exec("select 1 from sqlite_master where sql like '%unicase%' limit 1").length > 0
  if (hasUnicase) {
    db.exec('PRAGMA writable_schema=ON')
    db.exec("UPDATE sqlite_master SET sql = replace(sql, 'COLLATE unicase', '') WHERE sql LIKE '%unicase%'")
    db.exec('PRAGMA writable_schema=OFF')
    const patched = db.export()
    db.close()
    db = new SQL.Database(patched)
  }
  return db
}

function rows(db, sql) {
  const res = db.exec(sql)
  if (!res.length) return []
  const { columns, values } = res[0]
  return values.map((v) => Object.fromEntries(columns.map((c, i) => [c, v[i]])))
}

function detectVersion(zip, metaBytes) {
  if (metaBytes) {
    const meta = decodeMessage(metaBytes)
    const v = pbUint(meta, 1)
    if (v === 3) return 'latest'
    if (v === 2) return 'legacy2'
    if (v === 1) return 'legacy1'
  }
  if (zip.file('collection.anki21b')) return 'latest'
  if (zip.file('collection.anki21')) return 'legacy2'
  return 'legacy1'
}

const COLLECTION_FILE = { latest: 'collection.anki21b', legacy2: 'collection.anki21', legacy1: 'collection.anki2' }

// ---------- esquema 18 (protobuf) ----------

function presetFromProto(c) {
  const params6 = pbFloats(c, 6)
  const params5 = pbFloats(c, 5)
  const params4 = pbFloats(c, 3)
  return {
    learn_steps: roundAll(pbFloats(c, 1), 3),
    relearn_steps: roundAll(pbFloats(c, 2), 3),
    fsrs_params: roundAll(params6.length ? params6 : params5.length ? params5 : params4, 4),
    new_per_day: pbUint(c, 9) ?? 0,
    reviews_per_day: pbUint(c, 10) ?? 0,
    maximum_review_interval: pbUint(c, 16),
    minimum_lapse_interval: pbUint(c, 17),
    graduating_interval_good: pbUint(c, 18),
    graduating_interval_easy: pbUint(c, 19),
    new_card_insert_order: pbUint(c, 20) ?? 0,
    leech_action: pbUint(c, 21) ?? 0,
    leech_threshold: pbUint(c, 22),
    disable_autoplay: pbBool(c, 23) ?? false,
    cap_answer_time_to_secs: pbUint(c, 24),
    show_timer: pbBool(c, 25) ?? false,
    skip_question_when_replaying_answer: pbBool(c, 26) ?? false,
    bury_new: pbBool(c, 27) ?? false,
    bury_reviews: pbBool(c, 28) ?? false,
    bury_interday_learning: pbBool(c, 29) ?? false,
    new_mix: pbUint(c, 30) ?? 0,
    interday_learning_mix: pbUint(c, 31) ?? 0,
    new_card_sort_order: pbUint(c, 32) ?? 0,
    review_order: pbUint(c, 33) ?? 0,
    new_card_gather_priority: pbUint(c, 34) ?? 0,
    question_action: pbUint(c, 36) ?? 0,
    desired_retention: round(pbFloat(c, 37), 3),
    stop_timer_on_answer: pbBool(c, 38) ?? false,
    seconds_to_show_question: round(pbFloat(c, 41), 2) ?? 0,
    seconds_to_show_answer: round(pbFloat(c, 42), 2) ?? 0,
    answer_action: pbUint(c, 43) ?? 0,
    wait_for_audio: pbBool(c, 44) ?? false,
  }
}

function parseLatest(db) {
  const presets = rows(db, 'select id, name, config from deck_config').map((r) => ({
    ankiId: Number(r.id),
    nome: r.name,
    config: presetFromProto(decodeMessage(r.config)),
  }))

  const decks = rows(db, 'select id, name, kind from decks').map((r) => {
    const kind = decodeMessage(r.kind)
    const normal = pbMessage(kind, 1)
    return {
      ankiId: Number(r.id),
      nome: r.name.replaceAll('\x1f', '::'),
      filtered: !normal,
      presetAnkiId: normal ? pbUint(normal, 1) : null,
      descricao: normal ? pbString(normal, 4) : '',
      overrides: normal
        ? {
            review_limit: pbUint(normal, 6) ?? null,
            new_limit: pbUint(normal, 7) ?? null,
          }
        : {},
    }
  })

  const fieldRows = rows(db, 'select ntid, ord, name from fields')
  const templateRows = rows(db, 'select ntid, ord, name, config from templates')
  const noteTypes = rows(db, 'select id, name, config from notetypes').map((r) => {
    const c = decodeMessage(r.config)
    const id = Number(r.id)
    return {
      ankiId: id,
      nome: r.name,
      kind: pbUint(c, 1) === 1 ? 'cloze' : 'normal',
      sortField: pbUint(c, 2) ?? 0,
      css: pbString(c, 3),
      fields: fieldRows
        .filter((f) => Number(f.ntid) === id)
        .sort((a, b) => a.ord - b.ord)
        .map((f) => ({ name: f.name, ord: f.ord })),
      templates: templateRows
        .filter((t) => Number(t.ntid) === id)
        .sort((a, b) => a.ord - b.ord)
        .map((t) => {
          const tc = decodeMessage(t.config)
          return { name: t.name, ord: t.ord, qfmt: pbString(tc, 1), afmt: pbString(tc, 2) }
        }),
    }
  })

  return { presets, decks, noteTypes }
}

// ---------- esquema 11 (JSON na tabela col) ----------

function presetFromLegacy(c) {
  const n = c.new || {}
  const rv = c.rev || {}
  const lp = c.lapse || {}
  return {
    learn_steps: n.delays,
    graduating_interval_good: n.ints?.[0],
    graduating_interval_easy: n.ints?.[1],
    // No formato antigo 0 = aleatório e 1 = sequencial (ao contrário do novo).
    new_card_insert_order: n.order === 0 ? 1 : 0,
    new_per_day: n.perDay,
    bury_new: n.bury,
    reviews_per_day: rv.perDay,
    maximum_review_interval: rv.maxIvl,
    bury_reviews: rv.bury,
    relearn_steps: lp.delays,
    minimum_lapse_interval: lp.minInt,
    leech_threshold: lp.leechFails,
    leech_action: lp.leechAction,
    cap_answer_time_to_secs: c.maxTaken,
    show_timer: c.timer === undefined ? undefined : Boolean(c.timer),
    disable_autoplay: c.autoplay === undefined ? undefined : !c.autoplay,
    skip_question_when_replaying_answer: c.replayq === undefined ? undefined : !c.replayq,
    bury_interday_learning: c.buryInterdayLearning,
    new_mix: c.newMix,
    interday_learning_mix: c.interdayLearningMix,
    review_order: c.reviewOrder,
    new_card_sort_order: c.newSortOrder,
    new_card_gather_priority: c.newGatherPriority,
    desired_retention: c.desiredRetention,
    fsrs_params: c.fsrsParams6?.length ? c.fsrsParams6 : c.fsrsParams5?.length ? c.fsrsParams5 : c.fsrsWeights,
    stop_timer_on_answer: c.stopTimerOnAnswer,
    seconds_to_show_question: c.secondsToShowQuestion,
    seconds_to_show_answer: c.secondsToShowAnswer,
    question_action: c.questionAction,
    answer_action: c.answerAction,
    wait_for_audio: c.waitForAudio,
  }
}

function parseLegacy(db) {
  const col = rows(db, 'select models, decks, dconf from col')[0]
  const models = JSON.parse(col.models || '{}')
  const decksJson = JSON.parse(col.decks || '{}')
  const dconf = JSON.parse(col.dconf || '{}')

  const presets = Object.values(dconf).map((c) => ({
    ankiId: Number(c.id),
    nome: c.name,
    config: presetFromLegacy(c),
  }))

  const decks = Object.values(decksJson).map((d) => ({
    ankiId: Number(d.id),
    nome: d.name,
    filtered: Boolean(d.dyn),
    presetAnkiId: d.dyn ? null : Number(d.conf),
    descricao: d.desc || '',
    overrides: { review_limit: d.reviewLimit ?? null, new_limit: d.newLimit ?? null },
  }))

  const noteTypes = Object.values(models).map((m) => ({
    ankiId: Number(m.id),
    nome: m.name,
    kind: m.type === 1 ? 'cloze' : 'normal',
    sortField: m.sortf || 0,
    css: m.css || '',
    fields: [...(m.flds || [])].sort((a, b) => a.ord - b.ord).map((f) => ({ name: f.name, ord: f.ord })),
    templates: [...(m.tmpls || [])]
      .sort((a, b) => a.ord - b.ord)
      .map((t) => ({ name: t.name, ord: t.ord, qfmt: t.qfmt, afmt: t.afmt })),
  }))

  return { presets, decks, noteTypes }
}

// ---------- mídia ----------

async function sha1Hex(bytes) {
  const digest = await crypto.subtle.digest('SHA-1', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function parseMedia(zip, version) {
  const file = zip.file('media')
  if (!file) return []
  const raw = await file.async('uint8array')
  if (version === 'latest') {
    const manifest = decodeMessage(unzstd(raw))
    return pbMessages(manifest, 1).map((e, index) => {
      const sha1 = pbBytes(e, 3)
      return {
        name: pbString(e, 1),
        size: pbUint(e, 2) ?? 0,
        zipEntry: String(index),
        sha1: sha1 ? Array.from(sha1, (b) => b.toString(16).padStart(2, '0')).join('') : null,
      }
    })
  }
  const map = JSON.parse(new TextDecoder().decode(raw) || '{}')
  return Object.entries(map).map(([zipEntry, name]) => ({ name, size: 0, zipEntry, sha1: null }))
}

// Lê o conteúdo de uma mídia já descompactado e garante o sha1.
export async function readMedia(zip, entry) {
  const file = zip.file(entry.zipEntry)
  if (!file) return null
  const bytes = unzstd(await file.async('uint8array'))
  const sha1 = entry.sha1 || (await sha1Hex(bytes))
  return { bytes, sha1 }
}

// ---------- entrada principal ----------

export async function parseApkg(fileBytes, SQL) {
  const zip = await JSZip.loadAsync(fileBytes)
  const metaFile = zip.file('meta')
  const version = detectVersion(zip, metaFile ? await metaFile.async('uint8array') : null)
  const collectionFile = zip.file(COLLECTION_FILE[version])
  if (!collectionFile) throw new Error('Arquivo do Anki inválido: não achei a coleção dentro dele.')

  let bytes = await collectionFile.async('uint8array')
  if (version === 'latest') bytes = unzstd(bytes)
  const db = openDb(SQL, bytes)

  try {
    const crt = Number(rows(db, 'select crt from col')[0]?.crt || 0)
    const { presets, decks, noteTypes } = version === 'latest' ? parseLatest(db) : parseLegacy(db)

    const notes = rows(db, 'select id, guid, mid, mod, tags, flds from notes').map((n) => ({
      ankiId: Number(n.id),
      guid: n.guid,
      noteTypeAnkiId: Number(n.mid),
      mod: Number(n.mod),
      tags: String(n.tags || '').trim().split(/\s+/).filter(Boolean),
      fields: String(n.flds).split('\x1f'),
    }))

    const cards = rows(
      db,
      'select id, nid, did, ord, type, queue, due, ivl, factor, reps, lapses, left, odue, odid, flags, data from cards'
    ).map((c) => {
      let data = {}
      try {
        data = c.data ? JSON.parse(c.data) : {}
      } catch {
        data = {}
      }
      // Cartão em baralho filtrado: o baralho "de verdade" é o original.
      const inFiltered = Number(c.odid) !== 0
      return {
        ankiId: Number(c.id),
        noteAnkiId: Number(c.nid),
        deckAnkiId: Number(inFiltered ? c.odid : c.did),
        ord: c.ord,
        type: c.type,
        queue: c.queue,
        due: Number(inFiltered && c.odue ? c.odue : c.due),
        ivl: c.ivl,
        factor: c.factor,
        reps: c.reps,
        lapses: c.lapses,
        left: c.left,
        flags: c.flags,
        data,
      }
    })

    const revlog = rows(db, 'select id, cid, ease, ivl, lastIvl, factor, time, type from revlog').map((r) => ({
      ankiId: Number(r.id),
      cardAnkiId: Number(r.cid),
      ease: r.ease,
      ivl: r.ivl,
      time: r.time,
      type: r.type,
    }))

    const media = await parseMedia(zip, version)

    return { version, crt, presets, decks, noteTypes, notes, cards, revlog, media, zip }
  } finally {
    db.close()
  }
}

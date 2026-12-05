// Agendamento com FSRS (ts-fsrs), configurado pelas opções do preset do
// baralho do cartão, mais as regras do Anki que ficam fora do algoritmo:
// dia que vira às 4h, sanguessuga e o texto do intervalo nos botões.

import { createEmptyCard, fsrs, generatorParameters, migrateParameters } from 'ts-fsrs'
import { toLocalISO } from '../dates.js'

export const RATINGS = [
  { value: 1, label: 'Errei', key: '1' },
  { value: 2, label: 'Difícil', key: '2' },
  { value: 3, label: 'Bom', key: '3' },
  { value: 4, label: 'Fácil', key: '4' },
]

export const STATE_NEW = 0
export const STATE_LEARNING = 1
export const STATE_REVIEW = 2
export const STATE_RELEARNING = 3

const DAY_MS = 86400000
const schedulerCache = new Map()

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const toSteps = (minutes) => (minutes || []).filter((m) => m > 0).map((m) => `${m}m`)

export function schedulerFor(config) {
  const key = JSON.stringify([
    config.desired_retention,
    config.maximum_review_interval,
    config.fsrs_params,
    config.learn_steps,
    config.relearn_steps,
  ])
  let f = schedulerCache.get(key)
  if (!f) {
    let w
    if (config.fsrs_params?.length) {
      try {
        w = migrateParameters(config.fsrs_params)
      } catch {
        w = undefined
      }
    }
    f = fsrs(
      generatorParameters({
        request_retention: clamp(Number(config.desired_retention) || 0.9, 0.7, 0.99),
        maximum_interval: Math.max(1, Number(config.maximum_review_interval) || 36500),
        w,
        enable_fuzz: true,
        enable_short_term: true,
        learning_steps: toSteps(config.learn_steps),
        relearning_steps: toSteps(config.relearn_steps),
      })
    )
    schedulerCache.set(key, f)
  }
  return f
}

export function rowToCard(row) {
  if (row.state === STATE_NEW) return createEmptyCard(new Date(row.due))
  return {
    due: new Date(row.due),
    stability: row.stability,
    difficulty: row.difficulty,
    elapsed_days: 0,
    scheduled_days: row.scheduled_days,
    learning_steps: row.learning_steps,
    reps: row.reps,
    lapses: row.lapses,
    state: row.state,
    last_review: row.last_review ? new Date(row.last_review) : undefined,
  }
}

export function cardToPatch(card) {
  return {
    state: card.state,
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    scheduled_days: card.scheduled_days,
    learning_steps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    last_review: card.last_review ? new Date(card.last_review).toISOString() : null,
  }
}

export function previewRatings(row, config, now) {
  const preview = schedulerFor(config).repeat(rowToCard(row), now)
  return Object.fromEntries(RATINGS.map((r) => [r.value, preview[r.value]]))
}

export function answer(row, config, now, rating) {
  return schedulerFor(config).next(rowToCard(row), now, rating)
}

export function retrievability(row, config, now) {
  if (row.state === STATE_NEW) return null
  try {
    return schedulerFor(config).get_retrievability(rowToCard(row), now, false)
  } catch {
    return null
  }
}

// Volta o cartão pra "novo" (Esquecer), mantendo contagem se pedido.
export function forget(row, config, now) {
  return schedulerFor(config).forget(rowToCard(row), now, true)
}

// Sanguessuga: igual ao Anki, dispara no limite e depois a cada metade dele.
export function isLeech(lapses, threshold) {
  if (!threshold || lapses < threshold) return false
  const every = Math.max(1, Math.ceil(threshold / 2))
  return (lapses - threshold) % every === 0
}

export function formatInterval(ms) {
  const min = ms / 60000
  if (min < 1) return '<1min'
  if (min < 60) return `${Math.round(min)}min`
  const h = min / 60
  if (h < 24) return `${Math.round(h)}h`
  const d = h / 24
  if (d < 30) return `${Math.round(d)}d`
  const fmt = (x) => (Math.round(x * 10) / 10).toLocaleString('pt-BR')
  const mo = d / 30.4
  if (mo < 12) return `${fmt(mo)} mês`
  return `${fmt(d / 365)} a`
}

// "Dia do Anki": começa no horário configurado (4h por padrão), então uma
// revisão às 2h da manhã ainda conta pro dia anterior.
export function ankiDay(now, nextDayStartsAt = 4) {
  const start = new Date(now)
  start.setHours(nextDayStartsAt, 0, 0, 0)
  if (now < start) start.setDate(start.getDate() - 1)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { start, end, today: toLocalISO(start) }
}

export function isIntradayLearning(row) {
  if (row.state !== STATE_LEARNING && row.state !== STATE_RELEARNING) return false
  const due = new Date(row.due).getTime()
  const last = row.last_review ? new Date(row.last_review).getTime() : due
  return due - last < DAY_MS
}

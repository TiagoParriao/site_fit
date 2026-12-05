// Busca no estilo do Anki (subconjunto):
//   palavra  "frase exata"  -excluir  a or b
//   deck:Nome (inclui sub-baralhos)  tag:x  note:Tipo  card:1 / card:Nome
//   is:new is:learn is:review is:due is:suspended is:buried is:flagged
//   flag:1..7  added:7 (últimos 7 dias)  Campo:valor
// Curingas: * (qualquer coisa) e _ (um caractere). Sem diferença de maiúscula.

import { stripHtml } from './render.js'
import { isIntradayLearning } from './scheduler.js'

function tokenize(query) {
  const tokens = []
  const re = /(-?)(?:([^\s:"]+):)?(?:"([^"]*)"|(\S+))/g
  let m
  while ((m = re.exec(query))) {
    tokens.push({ neg: m[1] === '-', key: m[2]?.toLowerCase() || null, value: m[3] ?? m[4] ?? '' })
  }
  return tokens
}

const wildcard = (pattern, exact) => {
  const body = pattern
    .split('')
    .map((c) => (c === '*' ? '.*' : c === '_' ? '.' : c.replace(/[.+?^${}()|[\]\\]/g, '\\$&')))
    .join('')
  return new RegExp(exact ? `^${body}$` : body, 'i')
}

function matcher(token, ctx) {
  const { key, value } = token
  const v = value.toLowerCase()
  switch (key) {
    case null: {
      const re = wildcard(value, false)
      return (c) => re.test(c._text)
    }
    case 'deck': {
      const re = wildcard(value, true)
      return (c) => {
        const name = c._deck || ''
        return re.test(name) || name.split('::').some((_, i, parts) => re.test(parts.slice(0, i + 1).join('::')))
      }
    }
    case 'tag': {
      if (v === 'none') return (c) => c._tags.length === 0
      const re = wildcard(value, true)
      return (c) => c._tags.some((t) => re.test(t) || t.toLowerCase().startsWith(`${v}::`))
    }
    case 'note': {
      const re = wildcard(value, true)
      return (c) => re.test(c._type)
    }
    case 'card': {
      if (/^\d+$/.test(value)) return (c) => c.ord + 1 === Number(value)
      const re = wildcard(value, true)
      return (c) => re.test(c._template)
    }
    case 'flag':
      return (c) => c.flag === Number(value)
    case 'added': {
      const since = Date.now() - Number(value) * 86400000
      return (c) => new Date(c.created_at).getTime() >= since
    }
    case 'is':
      switch (v) {
        case 'new':
          return (c) => c.state === 0
        case 'learn':
          return (c) => c.state === 1 || c.state === 3
        case 'review':
          return (c) => c.state === 2 || c.state === 3
        case 'due':
          return (c) => c.state !== 0 && new Date(c.due) < ctx.day.end
        case 'suspended':
          return (c) => c.suspended
        case 'buried':
          return (c) => Boolean(c.buried_until && c.buried_until >= ctx.day.today)
        case 'flagged':
          return (c) => c.flag > 0
        case 'intraday':
          return (c) => isIntradayLearning(c)
        default:
          return () => false
      }
    default: {
      // Campo:valor
      const re = wildcard(value, true)
      return (c) => {
        const field = c._fields[key]
        return field !== undefined && re.test(stripHtml(field))
      }
    }
  }
}

// Devolve uma função (cartão enriquecido) => boolean.
export function compileSearch(query, ctx) {
  const tokens = tokenize(query.trim())
  if (!tokens.length) return () => true
  const groups = [[]]
  for (const t of tokens) {
    if (!t.key && !t.neg && t.value.toLowerCase() === 'or') groups.push([])
    else groups[groups.length - 1].push(t)
  }
  const compiled = groups
    .filter((g) => g.length)
    .map((g) =>
      g.map((t) => {
        const m = matcher(t, ctx)
        return t.neg ? (c) => !m(c) : m
      })
    )
  return (c) => compiled.some((g) => g.every((m) => m(c)))
}

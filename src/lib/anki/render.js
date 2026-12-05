// Renderização dos modelos de cartão com a sintaxe do Anki:
//   {{Campo}}  {{#Campo}}...{{/Campo}}  {{^Campo}}...{{/Campo}}  {{FrontSide}}
//   filtros (aplicados da direita pra esquerda): text, cloze, cloze-only,
//   type (inclusive type:cloze e type:nc), hint, furigana, kana, kanji, tts
//   campos especiais: Tags, Type, Deck, Subdeck, Card, CardFlag
// A mídia ainda sai com o nome do arquivo; quem troca pelo endereço real é o
// CardFrame (media.js), depois de pedir as URLs assinadas.

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])

export function stripHtml(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim()
}

const fieldIsEmpty = (v) => stripHtml(String(v || '').replace(/\[sound:[^\]]*\]/g, 'x')).length === 0 && !/<img/i.test(v || '')

// ---------- cloze ----------

export function parseCloze(text) {
  const root = { children: [] }
  const stack = [root]
  const top = () => stack[stack.length - 1]
  let buf = ''
  const flush = () => {
    if (!buf) return
    const t = top()
    if (t.inHint) t.hint += buf
    else t.children.push(buf)
    buf = ''
  }
  let i = 0
  while (i < text.length) {
    if (text[i] === '{' && text[i + 1] === '{') {
      const m = /^\{\{c(\d+)::/.exec(text.slice(i, i + 16))
      if (m) {
        flush()
        const node = { ord: Number(m[1]), children: [], hint: null, inHint: false }
        top().children.push(node)
        stack.push(node)
        i += m[0].length
        continue
      }
    }
    if (stack.length > 1 && text[i] === ':' && text[i + 1] === ':' && !top().inHint) {
      flush()
      top().inHint = true
      top().hint = ''
      i += 2
      continue
    }
    if (stack.length > 1 && text[i] === '}' && text[i + 1] === '}') {
      flush()
      stack.pop()
      i += 2
      continue
    }
    buf += text[i++]
  }
  flush()
  // Cloze sem fechar: o conteúdo continua como texto comum.
  return root.children
}

export function clozeNumbers(text) {
  const nums = new Set()
  const walk = (nodes) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue
      nums.add(n.ord)
      walk(n.children)
    }
  }
  walk(parseCloze(String(text || '')))
  return nums
}

function renderClozeNodes(nodes, ord, side) {
  return nodes
    .map((n) => {
      if (typeof n === 'string') return n
      const inner = renderClozeNodes(n.children, ord, side)
      if (n.ord === ord) {
        if (side === 'q') {
          return `<span class="cloze" data-ordinal="${ord}">[${n.hint ? n.hint : '...'}]</span>`
        }
        return `<span class="cloze" data-ordinal="${ord}">${inner}</span>`
      }
      return `<span class="cloze-inactive" data-ordinal="${n.ord}">${inner}</span>`
    })
    .join('')
}

function clozeAnswers(text, ord) {
  const out = []
  const walk = (nodes) => {
    for (const n of nodes) {
      if (typeof n === 'string') continue
      if (n.ord === ord) out.push(stripHtml(renderClozeNodes(n.children, ord, 'a')))
      else walk(n.children)
    }
  }
  walk(parseCloze(String(text || '')))
  return out
}

// ---------- digitar a resposta ----------

function lcsMask(a, b) {
  const n = a.length
  const m = b.length
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const inA = new Array(n).fill(false)
  const inB = new Array(m).fill(false)
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      inA[i++] = true
      inB[j++] = true
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++
    else j++
  }
  return [inA, inB]
}

function spans(text, mask, okClass, badClass) {
  let out = ''
  let cur = null
  let buf = ''
  for (let i = 0; i < text.length; i++) {
    const cls = mask[i] ? okClass : badClass
    if (cls !== cur && buf) {
      out += `<span class="${cur}">${escapeHtml(buf)}</span>`
      buf = ''
    }
    cur = cls
    buf += text[i]
  }
  if (buf) out += `<span class="${cur}">${escapeHtml(buf)}</span>`
  return out
}

export function compareTyped(expected, typed) {
  const exp = expected.normalize('NFC')
  const got = (typed || '').normalize('NFC').trim()
  if (got === exp) return `<code id="typeans"><span class="typeGood">${escapeHtml(exp)}</span></code>`
  if (!got) return `<code id="typeans"><span class="typeMissed">${escapeHtml(exp)}</span></code>`
  const [inGot, inExp] = lcsMask(got, exp)
  return `<code id="typeans">${spans(got, inGot, 'typeGood', 'typeBad')}<br><span id="typearrow">&darr;</span><br>${spans(
    exp,
    inExp,
    'typeGood',
    'typeMissed'
  )}</code>`
}

// ---------- filtros ----------

const FURIGANA = / ?([^ >]+?)\[(.+?)\]/g

function applyFilter(name, value, ctx, fieldName) {
  const filter = name.trim()
  if (filter === 'text') return stripHtml(value)
  if (filter === 'cloze') return renderClozeNodes(parseCloze(value), ctx.clozeOrd, ctx.side)
  if (filter === 'cloze-only') return clozeAnswers(value, ctx.clozeOrd).join(', ')
  if (filter === 'hint') {
    if (fieldIsEmpty(value)) return ''
    return `<a class="hint" href="#" onclick="this.style.display='none';this.nextElementSibling.style.display='block';return false;">${escapeHtml(
      fieldName
    )}</a><div class="hint" style="display:none">${value}</div>`
  }
  if (filter === 'furigana') return value.replace(FURIGANA, '<ruby><rb>$1</rb><rt>$2</rt></ruby>')
  if (filter === 'kana') return value.replace(FURIGANA, '$2')
  if (filter === 'kanji') return value.replace(FURIGANA, '$1')
  if (filter.startsWith('tts')) {
    const lang = filter.split(/\s+/)[1] || ''
    const text = stripHtml(value)
    if (!text) return ''
    return `<a class="replay-button tts" href="#" data-tts-lang="${escapeHtml(lang)}" data-tts-text="${escapeHtml(text)}" aria-label="Ouvir"></a>`
  }
  return value
}

// ---------- modelo ----------

function tokenize(template) {
  const tokens = []
  const re = /\{\{([#^/]?)([^}]*)\}\}/g
  let last = 0
  let m
  while ((m = re.exec(template))) {
    if (m.index > last) tokens.push({ t: 'text', v: template.slice(last, m.index) })
    tokens.push({ t: m[1] || 'var', v: m[2].trim() })
    last = re.lastIndex
  }
  if (last < template.length) tokens.push({ t: 'text', v: template.slice(last) })
  return tokens
}

function lookupField(ctx, name) {
  if (name in ctx.fields) return ctx.fields[name]
  const lower = name.toLowerCase()
  for (const k of Object.keys(ctx.fields)) if (k.toLowerCase() === lower) return ctx.fields[k]
  return undefined
}

function resolveName(ctx, name) {
  switch (name) {
    case 'FrontSide':
      return ctx.frontSide ?? ''
    case 'Tags':
      return ctx.tags
    case 'Type':
      return ctx.noteTypeName
    case 'Deck':
      return ctx.deckName
    case 'Subdeck':
      return ctx.deckName.split('::').pop()
    case 'Card':
      return ctx.templateName
    case 'CardFlag':
      return ctx.flag ? `flag${ctx.flag}` : ''
    default:
      return lookupField(ctx, name)
  }
}

function renderVar(expr, ctx) {
  const parts = expr.split(':')
  const name = parts.pop().trim()
  const filters = parts

  if (filters[0]?.trim() === 'type') {
    const isCloze = filters.some((f) => f.trim() === 'cloze')
    const raw = lookupField(ctx, name) ?? ''
    const expected = isCloze ? clozeAnswers(raw, ctx.clozeOrd).join(', ') : stripHtml(raw)
    if (ctx.side === 'q') {
      if (ctx.forFrontSide) return ''
      return '<center><input type="text" id="typeans" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></center>'
    }
    return `<center>${compareTyped(expected, ctx.typed)}</center>`
  }

  let value = resolveName(ctx, name)
  if (value === undefined) return ''
  value = String(value)
  for (const f of [...filters].reverse()) value = applyFilter(f, value, ctx, name)
  return value
}

function renderTokens(tokens, ctx) {
  let out = ''
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.t === 'text') out += tok.v
    else if (tok.t === 'var') out += renderVar(tok.v, ctx)
    else if (tok.t === '#' || tok.t === '^') {
      let depth = 1
      let j = i + 1
      for (; j < tokens.length; j++) {
        if ((tokens[j].t === '#' || tokens[j].t === '^') && tokens[j].v === tok.v) depth++
        else if (tokens[j].t === '/' && tokens[j].v === tok.v && --depth === 0) break
      }
      const inner = tokens.slice(i + 1, j)
      const value = resolveName(ctx, tok.v)
      const empty = fieldIsEmpty(value)
      if ((tok.t === '#' && !empty) || (tok.t === '^' && empty)) out += renderTokens(inner, ctx)
      i = j
    }
  }
  return out
}

export function renderTemplate(template, ctx) {
  return renderTokens(tokenize(template || ''), ctx)
}

function buildContext({ noteType, note, card, deckName }) {
  const fields = {}
  const sorted = [...noteType.fields].sort((a, b) => a.ord - b.ord)
  sorted.forEach((f, i) => {
    fields[f.name] = note.fields[i] ?? ''
  })
  const template =
    noteType.kind === 'cloze'
      ? noteType.templates[0]
      : noteType.templates.find((t) => t.ord === card.ord) || noteType.templates[0]
  return {
    template,
    ctx: {
      fields,
      tags: (note.tags || []).join(' '),
      noteTypeName: noteType.nome,
      deckName: deckName || '',
      templateName: template?.name || '',
      flag: card.flag || 0,
      clozeOrd: (card.ord || 0) + 1,
    },
  }
}

export function renderQuestion(args) {
  const { template, ctx } = buildContext(args)
  return renderTemplate(template?.qfmt, { ...ctx, side: 'q' })
}

export function renderAnswer(args, typed) {
  const { template, ctx } = buildContext(args)
  const frontSide = renderTemplate(template?.qfmt, { ...ctx, side: 'q', forFrontSide: true })
  return renderTemplate(template?.afmt, { ...ctx, side: 'a', frontSide, typed })
}

export function templateHasTypeAnswer(noteType, card) {
  const t = noteType.kind === 'cloze' ? noteType.templates[0] : noteType.templates.find((x) => x.ord === card.ord)
  return /\{\{type:/.test(t?.qfmt || '')
}

// Quais cartões uma nota gera (usado ao adicionar/editar nota). Tipo normal:
// um por modelo cuja frente não fica vazia. Cloze: um por número c1, c2...
// presente nos campos usados com {{cloze:...}}.
export function cardOrdsFor(noteType, fields) {
  if (noteType.kind === 'cloze') {
    const names = new Set()
    for (const m of (noteType.templates[0]?.qfmt || '').matchAll(/\{\{[^}]*cloze:([^}]+)\}\}/g)) names.add(m[1].trim())
    const nums = new Set()
    noteType.fields.forEach((f, i) => {
      if (names.has(f.name)) for (const n of clozeNumbers(fields[i])) nums.add(n)
    })
    return [...nums].sort((a, b) => a - b).map((n) => n - 1)
  }
  const ords = []
  const blank = noteType.fields.map(() => '')
  const mediaCount = (html) => (html.match(/<img|\[sound:/gi) || []).length
  for (const t of noteType.templates) {
    const render = (f) => renderQuestion({ noteType, note: { fields: f, tags: [] }, card: { ord: t.ord }, deckName: '' })
    const filled = render(fields)
    const empty = render(blank)
    if (stripHtml(filled) !== stripHtml(empty) || mediaCount(filled) > mediaCount(empty)) ords.push(t.ord)
  }
  return ords
}

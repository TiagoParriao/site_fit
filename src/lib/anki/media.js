// Mídia do Anki: arquivos no bucket privado "anki-media", acessados por URL
// assinada. O HTML do cartão traz só o nome do arquivo (como no Anki); aqui
// trocamos pelo endereço real antes de mostrar.

import { chunk } from './data.js'

export const MEDIA_BUCKET = 'anki-media'
const SIGNED_SECONDS = 6 * 3600

const MIME = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  wav: 'audio/wav',
  flac: 'audio/flac',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  css: 'text/css',
  js: 'text/javascript',
}

export function extensionOf(name) {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name)
  return m ? m[1].toLowerCase() : ''
}

export function mimeFor(name) {
  return MIME[extensionOf(name)] || 'application/octet-stream'
}

export function storagePath(userId, sha1, name) {
  const ext = extensionOf(name)
  return `${userId}/${sha1}${ext ? `.${ext}` : ''}`
}

// Nomes de arquivo referenciados num HTML de cartão (ou CSS).
export function mediaRefs(html) {
  const names = new Set()
  const add = (n) => {
    if (!n || /^(https?:|data:|blob:|\/\/)/i.test(n)) return
    try {
      names.add(decodeURIComponent(n))
    } catch {
      names.add(n)
    }
  }
  for (const m of html.matchAll(/\[sound:([^\]]+)\]/g)) add(m[1].trim())
  for (const m of html.matchAll(/\b(?:src|data)\s*=\s*"([^"]+)"/gi)) add(m[1])
  for (const m of html.matchAll(/\b(?:src|data)\s*=\s*'([^']+)'/gi)) add(m[1])
  for (const m of html.matchAll(/\bsrc\s*=\s*([^\s"'>]+)/gi)) add(m[1])
  for (const m of html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) add(m[1])
  return names
}

export function createMediaResolver(supabase) {
  // nome → path (ou null se não existe). Busca só os nomes que o cartão usa,
  // em vez de baixar a lista inteira (baralhos grandes têm milhares).
  let paths = new Map()
  const urls = new Map()

  async function lookup(names) {
    const missing = [...names].filter((n) => !paths.has(n))
    if (!missing.length) return
    const target = paths
    const parts = await Promise.all(
      chunk(missing, 100).map(async (part) => {
        const { data, error } = await supabase.from('anki_media').select('nome, path').in('nome', part)
        if (error) throw error
        return data
      })
    )
    for (const n of missing) target.set(n, null)
    for (const rows of parts) for (const r of rows) target.set(r.nome, r.path)
  }

  async function resolve(names) {
    try {
      await lookup(names)
    } catch (err) {
      console.error('Falha ao buscar mídia', err)
    }
    const result = new Map()
    const now = Date.now()
    const missing = []
    for (const name of names) {
      const path = paths.get(name)
      if (!path) continue
      const cached = urls.get(path)
      if (cached && cached.exp > now) result.set(name, cached.url)
      else missing.push([name, path])
    }
    if (missing.length) {
      const paths = [...new Set(missing.map(([, p]) => p))]
      const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrls(paths, SIGNED_SECONDS)
      if (!error) {
        const exp = now + (SIGNED_SECONDS - 600) * 1000
        for (const item of data) if (item.signedUrl) urls.set(item.path, { url: item.signedUrl, exp })
        for (const [name, path] of missing) if (urls.has(path)) result.set(name, urls.get(path).url)
      }
    }
    return result
  }

  return {
    resolve,
    invalidate() {
      paths = new Map()
    },
  }
}

// Envia um arquivo escolhido/colado no editor e devolve o nome que deve ir
// no campo da nota. Mesmo nome com conteúdo diferente ganha um sufixo.
export async function uploadMediaFile(supabase, userId, file, preferredName) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const digest = await crypto.subtle.digest('SHA-1', bytes)
  const sha1 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  let name = (preferredName || file.name || `arquivo-${sha1.slice(0, 12)}`).replace(/[\\/[\]"]/g, '_')
  const path = storagePath(userId, sha1, name)
  const { data: existing } = await supabase.from('anki_media').select('path').eq('nome', name).maybeSingle()
  if (existing?.path === path) return name
  if (existing) {
    const dot = name.lastIndexOf('.')
    name = dot > 0 ? `${name.slice(0, dot)}_${sha1.slice(0, 8)}${name.slice(dot)}` : `${name}_${sha1.slice(0, 8)}`
  }
  const type = file.type || mimeFor(name)
  const { error } = await supabase.storage
    .from(MEDIA_BUCKET)
    .upload(path, new Blob([bytes], { type }), { contentType: type, upsert: true, cacheControl: '31536000' })
  if (error) throw error
  const { error: rowError } = await supabase
    .from('anki_media')
    .upsert({ user_id: userId, nome: name, path, size: bytes.length }, { onConflict: 'user_id,nome' })
  if (rowError) throw rowError
  return name
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Troca os nomes de arquivo pelas URLs e os [sound:...] por botões de tocar.
export function applyMediaUrls(html, urlMap) {
  let out = html
  for (const [name, url] of urlMap) {
    const variants = new Set([name, encodeURI(name), name.replace(/ /g, '%20')])
    for (const v of variants) {
      const re = new RegExp(`(\\b(?:src|data)\\s*=\\s*["']?)${escapeRe(v)}(?=["'\\s>])`, 'gi')
      out = out.replace(re, `$1${url}`)
      out = out.replace(new RegExp(`url\\(\\s*(["']?)${escapeRe(v)}\\1\\s*\\)`, 'gi'), `url("${url}")`)
    }
  }
  return out.replace(/\[sound:([^\]]+)\]/g, (_, name) => {
    const url = urlMap.get(name.trim())
    if (!url) return ''
    return `<a class="replay-button soundLink" href="#" data-sound="${url}" aria-label="Tocar áudio"></a>`
  })
}

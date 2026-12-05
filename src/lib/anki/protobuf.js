// Leitor mínimo de protobuf (só leitura), suficiente pros blobs do Anki.
// decodeMessage devolve { numeroDoCampo: [{ wt, val }] } e os helpers abaixo
// interpretam conforme o tipo declarado no .proto do Anki.

const td = new TextDecoder()

function readVarint(buf, pos) {
  let result = 0n
  let shift = 0n
  let b
  do {
    b = buf[pos++]
    result |= BigInt(b & 0x7f) << shift
    shift += 7n
  } while (b & 0x80)
  return [result, pos]
}

export function decodeMessage(buf) {
  const out = {}
  let pos = 0
  while (pos < buf.length) {
    let key
    ;[key, pos] = readVarint(buf, pos)
    const fieldNo = Number(key >> 3n)
    const wt = Number(key & 7n)
    let val
    if (wt === 0) {
      ;[val, pos] = readVarint(buf, pos)
    } else if (wt === 1) {
      val = buf.subarray(pos, pos + 8)
      pos += 8
    } else if (wt === 2) {
      let len
      ;[len, pos] = readVarint(buf, pos)
      len = Number(len)
      val = buf.subarray(pos, pos + len)
      pos += len
    } else if (wt === 5) {
      val = buf.subarray(pos, pos + 4)
      pos += 4
    } else {
      throw new Error(`protobuf: tipo de campo desconhecido ${wt}`)
    }
    ;(out[fieldNo] ||= []).push({ wt, val })
  }
  return out
}

export const pbString = (m, f) => (m[f] ? td.decode(m[f][0].val) : '')
export const pbBytes = (m, f) => (m[f] ? m[f][0].val : null)
export const pbMessage = (m, f) => (m[f] ? decodeMessage(m[f][0].val) : null)
export const pbMessages = (m, f) => (m[f] || []).map((e) => decodeMessage(e.val))
export const pbHas = (m, f) => Boolean(m[f])

export function pbUint(m, f) {
  if (!m[f]) return undefined
  return Number(m[f][0].val)
}

export function pbBool(m, f) {
  if (!m[f]) return undefined
  return m[f][0].val !== 0n
}

export function pbFloats(m, f) {
  const res = []
  for (const e of m[f] || []) {
    const dv = new DataView(e.val.buffer, e.val.byteOffset, e.val.byteLength)
    if (e.wt === 2) for (let i = 0; i + 4 <= e.val.length; i += 4) res.push(dv.getFloat32(i, true))
    else if (e.wt === 5) res.push(dv.getFloat32(0, true))
  }
  return res
}

export function pbFloat(m, f) {
  const v = pbFloats(m, f)
  return v.length ? v[0] : undefined
}

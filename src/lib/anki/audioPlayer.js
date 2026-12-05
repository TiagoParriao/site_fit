// Um único <audio> na página principal toca o som dos cartões.
//
// Navegadores (principalmente no iPhone) só deixam tocar som sozinho num
// elemento que já tocou depois de um toque da pessoa. O iframe do cartão é
// recriado a cada cartão e nunca recebe esse toque, então o som dele podia
// ser bloqueado. Aqui o elemento é sempre o mesmo: é "liberado" no primeiro
// toque (ex.: "Estudar agora") e daí em diante toca sozinho em todo cartão.

let audio = null
let silentUrl = null
let unlocked = false
let unlocking = false
let token = 0
let cancelCurrent = null
let pending = null

function element() {
  if (!audio) {
    audio = new Audio()
    audio.preload = 'auto'
  }
  return audio
}

// 0,1 s de silêncio em WAV, só pra liberar o elemento.
function silence() {
  if (silentUrl) return silentUrl
  const n = 800
  const buf = new ArrayBuffer(44 + n)
  const v = new DataView(buf)
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)))
  str(0, 'RIFF')
  v.setUint32(4, 36 + n, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, 8000, true)
  v.setUint32(28, 8000, true)
  v.setUint16(32, 1, true)
  v.setUint16(34, 8, true)
  str(36, 'data')
  v.setUint32(40, n, true)
  new Uint8Array(buf, 44).fill(128)
  silentUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }))
  return silentUrl
}

// Chamar dentro de um toque/clique/tecla da pessoa.
export function unlockAudio() {
  if (pending) {
    // O som de um cartão foi bloqueado: toca agora, já que houve um toque.
    const items = pending
    pending = null
    playItems(items)
    return
  }
  // Já tocando um som de cartão: o elemento já está liberado.
  if (unlocked || unlocking || cancelCurrent) return
  unlocking = true
  const a = element()
  a.src = silence()
  const p = a.play()
  Promise.resolve(p)
    .then(() => {
      unlocked = true
    })
    .catch(() => {})
    .finally(() => {
      unlocking = false
    })
  if (window.speechSynthesis) {
    try {
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(''))
    } catch {
      // sem TTS, tudo bem
    }
  }
}

export function stopAudio() {
  token++
  pending = null
  if (audio) audio.pause()
  if (window.speechSynthesis) window.speechSynthesis.cancel()
  const cancel = cancelCurrent
  cancelCurrent = null
  cancel?.()
}

function playUrl(url) {
  return new Promise((resolve) => {
    const a = element()
    const finish = (result) => {
      a.onended = null
      a.onerror = null
      cancelCurrent = null
      resolve(result)
    }
    cancelCurrent = () => finish('stopped')
    a.onended = () => finish('ok')
    a.onerror = () => finish('error')
    a.src = url
    const p = a.play()
    if (p)
      p.then(() => {
        unlocked = true
      }).catch((err) => finish(err?.name === 'NotAllowedError' ? 'blocked' : 'error'))
  })
}

function speak(text, lang) {
  return new Promise((resolve) => {
    if (!window.speechSynthesis || !text) return resolve('ok')
    const u = new SpeechSynthesisUtterance(text)
    if (lang) u.lang = lang.replace('_', '-')
    const finish = (result) => {
      cancelCurrent = null
      resolve(result)
    }
    cancelCurrent = () => finish('stopped')
    u.onend = () => finish('ok')
    u.onerror = () => finish('error')
    window.speechSynthesis.speak(u)
  })
}

// items: [{ sound: url } | { tts: texto, lang }], tocados em sequência.
// Resolve com { stopped, blocked, count } quando termina ou é interrompido.
export async function playItems(items) {
  stopAudio()
  const my = token
  for (let i = 0; i < items.length; i++) {
    if (my !== token) return { stopped: true, blocked: false, count: items.length }
    const item = items[i]
    const result = item.sound ? await playUrl(item.sound) : await speak(item.tts, item.lang)
    if (result === 'stopped' || my !== token) return { stopped: true, blocked: false, count: items.length }
    if (result === 'blocked') {
      pending = items.slice(i)
      return { stopped: false, blocked: true, count: items.length }
    }
  }
  return { stopped: false, blocked: false, count: items.length }
}

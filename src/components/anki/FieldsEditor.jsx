import { useRef, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import { uploadMediaFile } from '../../lib/anki/media.js'
import { clozeNumbers } from '../../lib/anki/render.js'

// Campos de uma nota. O conteúdo é HTML (igual ao Anki): os botões só
// envolvem o texto selecionado com as tags, e mídia entra como
// <img src="arquivo"> ou [sound:arquivo].
function FieldInput({ label, value, onChange, isCloze, nextCloze, autoFocus }) {
  const { userId, media } = useAnki()
  const ref = useRef(null)
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function replaceSelection(build) {
    const el = ref.current
    const start = el.selectionStart
    const end = el.selectionEnd
    const selected = value.slice(start, end)
    const inserted = build(selected)
    onChange(value.slice(0, start) + inserted + value.slice(end))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + inserted.length, start + inserted.length)
    })
  }

  const wrap = (tag) => replaceSelection((s) => `<${tag}>${s}</${tag}>`)

  async function insertFile(file, name) {
    setBusy(true)
    setError('')
    try {
      const stored = await uploadMediaFile(supabase, userId, file, name)
      media.invalidate()
      const isAudio = /^audio\//.test(file.type) || /\.(mp3|m4a|ogg|oga|opus|wav|flac|aac)$/i.test(stored)
      const isVideo = /^video\//.test(file.type) || /\.(mp4|webm|mov)$/i.test(stored)
      replaceSelection(() => (isAudio || isVideo ? `[sound:${stored}]` : `<img src="${stored}">`))
    } catch (err) {
      console.error(err)
      setError('Não foi possível enviar o arquivo.')
    } finally {
      setBusy(false)
    }
  }

  function handlePaste(e) {
    const file = [...(e.clipboardData?.files || [])][0]
    if (!file || !/^image\//.test(file.type)) return
    e.preventDefault()
    const ext = file.type.split('/')[1]?.replace('jpeg', 'jpg') || 'png'
    insertFile(file, `colado-${Date.now()}.${ext}`)
  }

  function handleKeyDown(e) {
    if (!(e.ctrlKey || e.metaKey)) return
    const k = e.key.toLowerCase()
    if (k === 'b') {
      e.preventDefault()
      wrap('b')
    } else if (k === 'i') {
      e.preventDefault()
      wrap('i')
    } else if (k === 'u') {
      e.preventDefault()
      wrap('u')
    } else if (isCloze && e.shiftKey && k === 'c') {
      e.preventDefault()
      replaceSelection((s) => `{{c${nextCloze(e.altKey)}::${s}}}`)
    }
  }

  return (
    <div className="anki-field">
      <div className="anki-field-head">
        <span>{label}</span>
        <span className="anki-field-tools">
          <button type="button" title="Negrito (Ctrl+B)" onClick={() => wrap('b')}>
            <b>B</b>
          </button>
          <button type="button" title="Itálico (Ctrl+I)" onClick={() => wrap('i')}>
            <i>I</i>
          </button>
          <button type="button" title="Sublinhado (Ctrl+U)" onClick={() => wrap('u')}>
            <u>U</u>
          </button>
          {isCloze && (
            <button type="button" title="Omissão (Ctrl+Shift+C)" onClick={() => replaceSelection((s) => `{{c${nextCloze(false)}::${s}}}`)}>
              [...]
            </button>
          )}
          <button type="button" title="Imagem, áudio ou vídeo" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? '...' : '📎'}
          </button>
        </span>
      </div>
      <textarea
        ref={ref}
        value={value}
        rows={value.length > 120 ? 4 : 2}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
      />
      <input
        ref={fileRef}
        type="file"
        accept="image/*,audio/*,video/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) insertFile(f)
        }}
      />
      {error && <p className="error">{error}</p>}
    </div>
  )
}

export default function FieldsEditor({ noteType, fields, setFields }) {
  const sorted = [...noteType.fields].sort((a, b) => a.ord - b.ord)
  const isCloze = noteType.kind === 'cloze'

  // Ctrl+Shift+C cria o próximo número; com Alt repete o maior existente.
  const nextCloze = (same) => {
    let max = 0
    for (const f of fields) for (const n of clozeNumbers(f)) max = Math.max(max, n)
    return same ? Math.max(1, max) : max + 1
  }

  return (
    <div className="anki-fields">
      {sorted.map((f, i) => (
        <FieldInput
          key={`${noteType.id}-${f.name}`}
          label={f.name}
          value={fields[i] ?? ''}
          isCloze={isCloze}
          nextCloze={nextCloze}
          autoFocus={i === 0}
          onChange={(v) => setFields((prev) => prev.map((x, j) => (j === i ? v : x)))}
        />
      ))}
    </div>
  )
}

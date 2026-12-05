import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import FieldsEditor from './FieldsEditor'
import CardFrame from './CardFrame'
import { addMissingCards, loadDecksAndPresets, parseTags } from '../../lib/anki/data.js'
import { newGuid, withDefaults } from '../../lib/anki/defaults.js'
import { cardOrdsFor, renderAnswer } from '../../lib/anki/render.js'
import { applyMediaUrls, mediaRefs } from '../../lib/anki/media.js'

export default function AddNote() {
  const { userId, settings, updateSettings, media } = useAnki()
  const [noteTypes, setNoteTypes] = useState([])
  const [decks, setDecks] = useState([])
  const [presets, setPresets] = useState([])
  const [typeId, setTypeId] = useState('')
  const [deckId, setDeckId] = useState('')
  const [fields, setFields] = useState([])
  const [tags, setTags] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [info, setInfo] = useState('')
  const [preview, setPreview] = useState(null)
  const [formKey, setFormKey] = useState(0)

  useEffect(() => {
    ;(async () => {
      const [{ data: types }, dp] = await Promise.all([
        supabase.from('anki_note_types').select('*').order('nome'),
        loadDecksAndPresets(supabase),
      ])
      setNoteTypes(types || [])
      setDecks(dp.decks)
      setPresets(dp.presets)
      const t = types?.find((x) => x.id === settings.last_note_type_id) || types?.[0]
      const d = dp.decks.find((x) => x.id === settings.last_deck_id) || dp.decks[0]
      if (t) {
        setTypeId(t.id)
        setFields(t.fields.map(() => ''))
      }
      if (d) setDeckId(d.id)
    })()
    // Só na abertura da tela.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const noteType = noteTypes.find((t) => t.id === typeId)
  const ords = useMemo(() => (noteType ? cardOrdsFor(noteType, fields) : []), [noteType, fields])

  function changeType(id) {
    const t = noteTypes.find((x) => x.id === id)
    setTypeId(id)
    // Mantém o que já foi digitado nos campos de mesma posição.
    setFields((prev) => t.fields.map((_, i) => prev[i] ?? ''))
    setFormKey((k) => k + 1)
  }

  async function showPreview() {
    if (!noteType || !ords.length) return
    const note = { fields, tags: parseTags(tags) }
    const deckName = decks.find((d) => d.id === deckId)?.nome || ''
    const html = renderAnswer({ noteType, note, card: { ord: ords[0] }, deckName })
    const names = mediaRefs(`${html}\n${noteType.css}`)
    const urls = names.size ? await media.resolve(names) : new Map()
    setPreview({ html: applyMediaUrls(html, urls), css: applyMediaUrls(noteType.css, urls), ord: ords[0] })
  }

  async function handleAdd(e) {
    e?.preventDefault()
    if (saving || !noteType || !deckId) return
    setError('')
    setInfo('')
    if (!ords.length) {
      setError(
        noteType.kind === 'cloze'
          ? 'Nenhuma omissão encontrada. Marque um trecho com o botão [...] (vira {{c1::...}}).'
          : 'Esta nota não gera nenhum cartão: preencha o campo da frente.'
      )
      return
    }
    setSaving(true)
    try {
      const { data: note, error: noteErr } = await supabase
        .from('anki_notes')
        .insert({ user_id: userId, note_type_id: noteType.id, guid: newGuid(), fields, tags: parseTags(tags) })
        .select('*')
        .single()
      if (noteErr) throw noteErr
      const deck = decks.find((d) => d.id === deckId)
      const preset = presets.find((p) => p.id === deck?.preset_id) || presets.find((p) => p.id === settings.default_preset_id)
      const n = await addMissingCards(supabase, userId, note, noteType, deckId, withDefaults(preset?.config).new_card_insert_order === 1)
      setInfo(`Nota adicionada (${n} ${n === 1 ? 'cartão' : 'cartões'}).`)
      setFields(noteType.fields.map(() => ''))
      setPreview(null)
      setFormKey((k) => k + 1)
      if (settings.last_note_type_id !== noteType.id || settings.last_deck_id !== deckId) {
        updateSettings({ last_note_type_id: noteType.id, last_deck_id: deckId })
      }
    } catch (err) {
      console.error(err)
      setError('Não foi possível adicionar a nota.')
    } finally {
      setSaving(false)
    }
  }

  if (!noteTypes.length) return <div className="page-loading">Carregando...</div>

  if (!decks.length) {
    return (
      <div className="card">
        <p>Crie um baralho na aba Baralhos (ou importe um) antes de adicionar notas.</p>
      </div>
    )
  }

  return (
    <form
      className="card anki-add"
      onSubmit={handleAdd}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleAdd(e)
      }}
    >
      <div className="grid-2">
        <label>
          Tipo de nota
          <select value={typeId} onChange={(e) => changeType(e.target.value)}>
            {noteTypes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.nome}
              </option>
            ))}
          </select>
        </label>
        <label>
          Baralho
          <select value={deckId} onChange={(e) => setDeckId(e.target.value)}>
            {decks.map((d) => (
              <option key={d.id} value={d.id}>
                {d.nome}
              </option>
            ))}
          </select>
        </label>
      </div>

      {noteType && <FieldsEditor key={formKey} noteType={noteType} fields={fields} setFields={setFields} />}

      <label>
        Tags (separadas por espaço)
        <input value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>

      <p className="anki-add-hint">
        {ords.length
          ? `Vai gerar ${ords.length} ${ords.length === 1 ? 'cartão' : 'cartões'}.`
          : 'Ainda não gera nenhum cartão.'}{' '}
        Ctrl+Enter adiciona.
      </p>
      {error && <p className="error">{error}</p>}
      {info && <p className="info">{info}</p>}

      <div className="form-actions">
        <button type="submit" disabled={saving}>
          {saving ? 'Adicionando...' : 'Adicionar'}
        </button>
        <button type="button" className="link-button" onClick={showPreview} disabled={!ords.length}>
          Pré-visualizar
        </button>
      </div>

      {preview && (
        <div className="anki-preview">
          <CardFrame html={preview.html} css={preview.css} ord={preview.ord} />
        </div>
      )}
    </form>
  )
}

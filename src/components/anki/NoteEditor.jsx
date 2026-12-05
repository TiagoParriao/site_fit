import { useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'
import FieldsEditor from './FieldsEditor'
import { addMissingCards, parseTags } from '../../lib/anki/data.js'

// Edição de uma nota existente (no estudo e no navegador). Salvar também
// cria cartões que passaram a existir (ex: um {{c3::...}} novo).
export default function NoteEditor({ note, noteType, onSaved, onCancel }) {
  const { userId } = useAnki()
  const [fields, setFields] = useState(() => noteType.fields.map((_, i) => note.fields[i] ?? ''))
  const [tags, setTags] = useState((note.tags || []).join(' '))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function handleSave(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const patch = { fields, tags: parseTags(tags), updated_at: new Date().toISOString() }
      const { data, error } = await supabase.from('anki_notes').update(patch).eq('id', note.id).select('*').single()
      if (error) throw error
      const { data: first } = await supabase.from('anki_cards').select('deck_id').eq('note_id', note.id).limit(1)
      if (first?.[0]) await addMissingCards(supabase, userId, data, noteType, first[0].deck_id, false)
      onSaved(data)
    } catch (err) {
      console.error(err)
      setError('Não foi possível salvar a nota.')
      setSaving(false)
    }
  }

  return (
    <form className="anki-note-editor" onSubmit={handleSave}>
      <p className="anki-note-type-label">Tipo de nota: {noteType.nome}</p>
      <FieldsEditor noteType={noteType} fields={fields} setFields={setFields} />
      <label>
        Tags (separadas por espaço)
        <input value={tags} onChange={(e) => setTags(e.target.value)} />
      </label>
      {error && <p className="error">{error}</p>}
      <div className="form-actions">
        <button type="submit" disabled={saving}>
          {saving ? 'Salvando...' : 'Salvar'}
        </button>
        <button type="button" className="link-button" onClick={onCancel} disabled={saving}>
          Cancelar
        </button>
      </div>
    </form>
  )
}

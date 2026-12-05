import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabaseClient'
import { useAnki } from './ankiContext.js'

const PHASES = {
  media: 'Enviando imagens e áudios',
  decks: 'Criando baralhos e presets',
  noteTypes: 'Gravando tipos de nota',
  notes: 'Gravando notas',
  cards: 'Gravando cartões',
  revlog: 'Gravando histórico de revisões',
}

// sql.js (SQLite em WebAssembly) só é baixado quando alguém importa.
async function loadSql() {
  const [{ default: initSqlJs }, { default: wasmUrl }] = await Promise.all([
    import('sql.js'),
    import('sql.js/dist/sql-wasm-browser.wasm?url'),
  ])
  return initSqlJs({ locateFile: () => wasmUrl })
}

const mb = (bytes) => `${(bytes / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`

export default function ImportApkg() {
  const { userId, settings, media } = useAnki()
  const navigate = useNavigate()
  const [stage, setStage] = useState('pick') // pick | reading | ready | importing | done
  const [parsed, setParsed] = useState(null)
  const [fileName, setFileName] = useState('')
  const [progress, setProgress] = useState(null)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')

  async function handleFile(file) {
    if (!file) return
    setError('')
    setFileName(file.name)
    setStage('reading')
    try {
      const [{ parseApkg }, SQL] = await Promise.all([import('../../lib/anki/apkgParse.js'), loadSql()])
      const data = await parseApkg(new Uint8Array(await file.arrayBuffer()), SQL)
      setParsed(data)
      setStage('ready')
    } catch (err) {
      console.error(err)
      setError('Não consegui ler esse arquivo. Ele precisa ser um .apkg ou .colpkg exportado pelo Anki.')
      setStage('pick')
    }
  }

  async function handleImport() {
    setStage('importing')
    setError('')
    try {
      const { importApkg } = await import('../../lib/anki/apkgImport.js')
      const res = await importApkg({
        parsed,
        supabase,
        userId,
        defaultPresetId: settings.default_preset_id,
        nextDayStartsAt: settings.next_day_starts_at,
        onProgress: setProgress,
      })
      media.invalidate()
      setResult(res)
      setStage('done')
    } catch (err) {
      console.error(err)
      setError(
        'A importação parou no meio. O que já foi gravado fica salvo — pode importar o mesmo arquivo de novo que nada se repete.'
      )
      setStage('ready')
    }
  }

  const summary = parsed && {
    decks: [...new Set(parsed.cards.map((c) => parsed.decks.find((d) => d.ankiId === c.deckAnkiId)?.nome).filter(Boolean))],
    notes: parsed.notes.length,
    cards: parsed.cards.length,
    news: parsed.cards.filter((c) => c.type === 0).length,
    revlog: parsed.revlog.length,
    media: parsed.media.length,
    mediaSize: parsed.media.reduce((s, m) => s + (m.size || 0), 0),
    noteTypes: parsed.noteTypes.filter((t) => parsed.notes.some((n) => n.noteTypeAnkiId === t.ankiId)).map((t) => t.nome),
  }

  return (
    <div className="card anki-import">
      <h2>Importar do Anki</h2>
      <p className="anki-import-help">
        No Anki: <em>Arquivo → Exportar</em>, formato <strong>Pacote de baralho (.apkg)</strong>, com &quot;Incluir mídia&quot;
        marcado (e &quot;Incluir informações de agendamento&quot; se quiser trazer o progresso). Tudo é lido no seu navegador
        e gravado só na sua conta.
      </p>

      {error && <p className="error">{error}</p>}

      {stage === 'pick' && (
        <label className="anki-file-drop">
          <input type="file" accept=".apkg,.colpkg,.zip" onChange={(e) => handleFile(e.target.files?.[0])} />
          <span>Escolher arquivo .apkg</span>
        </label>
      )}

      {stage === 'reading' && <p>Lendo {fileName}...</p>}

      {stage === 'ready' && summary && (
        <div className="anki-import-summary">
          <p>
            <strong>{fileName}</strong>
          </p>
          <ul>
            <li>Baralhos: {summary.decks.join(', ') || '—'}</li>
            <li>
              {summary.notes} notas e {summary.cards} cartões ({summary.news} novos)
            </li>
            <li>Tipos de nota: {summary.noteTypes.join(', ')}</li>
            <li>
              {summary.media} arquivos de mídia{summary.mediaSize ? ` (${mb(summary.mediaSize)})` : ''}
            </li>
            {summary.revlog > 0 && <li>{summary.revlog} revisões no histórico</li>}
          </ul>
          {summary.media > 300 && (
            <p className="anki-import-help">
              Com tanta mídia o envio pode levar alguns minutos. Deixe esta aba aberta; se fechar no meio, é só importar de
              novo que ele continua de onde parou.
            </p>
          )}
          <div className="form-actions">
            <button type="button" onClick={handleImport}>
              Importar
            </button>
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setParsed(null)
                setStage('pick')
              }}
            >
              Escolher outro arquivo
            </button>
          </div>
        </div>
      )}

      {stage === 'importing' && (
        <div className="anki-import-progress">
          <p>{PHASES[progress?.phase] || 'Preparando'}...</p>
          {progress?.total > 0 && (
            <>
              <progress value={progress.done} max={progress.total} />
              <small>
                {progress.done} de {progress.total}
              </small>
            </>
          )}
        </div>
      )}

      {stage === 'done' && result && (
        <div className="anki-import-summary">
          <p className="info">Importação concluída.</p>
          <ul>
            <li>
              {result.notesNew} notas novas{result.notesUpdated ? `, ${result.notesUpdated} atualizadas` : ''}
            </li>
            <li>{result.cardsNew} cartões novos</li>
            <li>
              Mídia: {result.mediaUploaded} enviados{result.mediaSkipped ? `, ${result.mediaSkipped} já existiam` : ''}
              {result.mediaRenamed ? `, ${result.mediaRenamed} renomeados (nome repetido com conteúdo diferente)` : ''}
            </li>
            {result.mediaFailed > 0 && (
              <li className="error">{result.mediaFailed} arquivos de mídia falharam — importe de novo para tentar só esses.</li>
            )}
            {result.revlog > 0 && <li>{result.revlog} revisões no histórico</li>}
          </ul>
          <div className="form-actions">
            <button type="button" onClick={() => navigate('/anki')}>
              Ver baralhos
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

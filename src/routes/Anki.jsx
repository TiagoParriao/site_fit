import { useCallback, useEffect, useMemo, useState } from 'react'
import { NavLink, Route, Routes, useMatch } from 'react-router-dom'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../context/AuthContext'
import { ensureAnkiBase, saveSettings } from '../lib/anki/data.js'
import { createMediaResolver } from '../lib/anki/media.js'
import { AnkiContext } from '../components/anki/ankiContext.js'
import DeckList from '../components/anki/DeckList'
import Study from '../components/anki/Study'
import DeckOptions from '../components/anki/DeckOptions'
import AddNote from '../components/anki/AddNote'
import Browser from '../components/anki/Browser'
import ImportApkg from '../components/anki/ImportApkg'

export default function Anki() {
  const { user } = useAuth()
  const [settings, setSettings] = useState(null)
  const [error, setError] = useState('')
  const media = useMemo(() => createMediaResolver(supabase), [])
  const studying = useMatch('/anki/estudar/:deckId')

  useEffect(() => {
    ensureAnkiBase(supabase, user.id)
      .then(setSettings)
      .catch((err) => {
        console.error(err)
        setError('Não foi possível abrir o Anki. Confira se a migração "anki" do schema.sql já foi rodada no Supabase.')
      })
  }, [user.id])

  const updateSettings = useCallback(
    async (patch) => {
      const next = { ...settings, ...patch }
      setSettings(next)
      await saveSettings(supabase, user.id, next)
    },
    [settings, user.id]
  )

  const ctx = useMemo(
    () => ({ userId: user.id, settings, updateSettings, media }),
    [user.id, settings, updateSettings, media]
  )

  return (
    <div className={`page anki-page${studying ? ' anki-page-study' : ''}`}>
      {!studying && (
        <header className="route-header">
          <span>Estudos</span>
          <h1>Anki</h1>
          <p>Seus baralhos com repetição espaçada (FSRS), só seus.</p>
        </header>
      )}

      <nav className="anki-tabs">
        <NavLink to="/anki" end>
          Baralhos
        </NavLink>
        <NavLink to="/anki/adicionar">Adicionar</NavLink>
        <NavLink to="/anki/navegar">Navegar</NavLink>
        <NavLink to="/anki/importar">Importar</NavLink>
      </nav>

      {error && <p className="error">{error}</p>}

      {settings && (
        <AnkiContext.Provider value={ctx}>
          <Routes>
            <Route index element={<DeckList />} />
            <Route path="estudar/:deckId" element={<Study />} />
            <Route path="opcoes/:deckId" element={<DeckOptions />} />
            <Route path="adicionar" element={<AddNote />} />
            <Route path="navegar" element={<Browser />} />
            <Route path="importar" element={<ImportApkg />} />
          </Routes>
        </AnkiContext.Provider>
      )}
      {!settings && !error && <div className="page-loading">Carregando...</div>}
    </div>
  )
}

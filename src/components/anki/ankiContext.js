import { createContext, useContext } from 'react'

// settings: opções gerais do Anki do usuário (dia vira às 4h, limites...).
// media: resolvedor de URLs assinadas das imagens/áudios.
export const AnkiContext = createContext(null)

export const useAnki = () => useContext(AnkiContext)

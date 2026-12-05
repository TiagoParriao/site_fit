// Valores padrão iguais aos do Anki. Os enums usam os mesmos números do
// Anki (proto/anki/deck_config.proto), então dá pra importar direto.

export const DEFAULT_PRESET_CONFIG = {
  // Limites diários
  new_per_day: 20,
  reviews_per_day: 200,
  // Novos cartões
  learn_steps: [1, 10], // minutos
  graduating_interval_good: 1,
  graduating_interval_easy: 4,
  new_card_insert_order: 0, // 0 sequencial, 1 aleatório
  // Falhas
  relearn_steps: [10],
  minimum_lapse_interval: 1,
  leech_threshold: 8,
  leech_action: 1, // 0 suspender, 1 só marcar
  // Ordem de exibição
  new_card_gather_priority: 0,
  new_card_sort_order: 0,
  new_mix: 0,
  interday_learning_mix: 0,
  review_order: 0,
  // FSRS
  desired_retention: 0.9,
  fsrs_params: [],
  // Enterrar
  bury_new: false,
  bury_reviews: false,
  bury_interday_learning: false,
  // Áudio
  disable_autoplay: false,
  skip_question_when_replaying_answer: false,
  // Temporizador
  cap_answer_time_to_secs: 60,
  show_timer: false,
  stop_timer_on_answer: false,
  // Avanço automático
  seconds_to_show_question: 0,
  seconds_to_show_answer: 0,
  wait_for_audio: true,
  question_action: 0, // 0 mostrar resposta, 1 mostrar lembrete
  answer_action: 0, // 0 enterrar, 1 errei, 2 bom, 3 difícil, 4 mostrar lembrete
  // Avançado
  maximum_review_interval: 36500,
}

// Opções que no Anki valem pra coleção inteira (ícone de globo).
export const DEFAULT_SETTINGS = {
  next_day_starts_at: 4,
  learn_ahead_mins: 20,
  new_ignore_review_limit: false,
  apply_all_parent_limits: false,
}

export function withDefaults(config) {
  const out = { ...DEFAULT_PRESET_CONFIG }
  for (const [k, v] of Object.entries(config || {})) if (v !== undefined && v !== null) out[k] = v
  return out
}

// Sem cor fixa: os tipos de nota de fábrica seguem o tema claro/escuro do
// site. Baralhos importados mantêm o CSS deles.
const BASIC_CSS = `.card {
    font-family: arial;
    font-size: 20px;
    line-height: 1.5;
    text-align: center;
}
`

const CLOZE_CSS = `${BASIC_CSS}
.cloze {
    font-weight: bold;
    color: blue;
}
.nightMode .cloze {
    color: lightblue;
}
`

const field = (name, ord) => ({ name, ord })
const tmpl = (name, ord, qfmt, afmt) => ({ name, ord, qfmt, afmt })

export const STOCK_NOTE_TYPES = [
  {
    nome: 'Básico',
    kind: 'normal',
    fields: [field('Frente', 0), field('Verso', 1)],
    templates: [tmpl('Cartão 1', 0, '{{Frente}}', '{{FrontSide}}\n\n<hr id=answer>\n\n{{Verso}}')],
    css: BASIC_CSS,
  },
  {
    nome: 'Básico (e cartão invertido)',
    kind: 'normal',
    fields: [field('Frente', 0), field('Verso', 1)],
    templates: [
      tmpl('Cartão 1', 0, '{{Frente}}', '{{FrontSide}}\n\n<hr id=answer>\n\n{{Verso}}'),
      tmpl('Cartão 2', 1, '{{Verso}}', '{{FrontSide}}\n\n<hr id=answer>\n\n{{Frente}}'),
    ],
    css: BASIC_CSS,
  },
  {
    nome: 'Básico (cartão invertido opcional)',
    kind: 'normal',
    fields: [field('Frente', 0), field('Verso', 1), field('Adicionar inverso', 2)],
    templates: [
      tmpl('Cartão 1', 0, '{{Frente}}', '{{FrontSide}}\n\n<hr id=answer>\n\n{{Verso}}'),
      tmpl('Cartão 2', 1, '{{#Adicionar inverso}}{{Verso}}{{/Adicionar inverso}}', '{{FrontSide}}\n\n<hr id=answer>\n\n{{Frente}}'),
    ],
    css: BASIC_CSS,
  },
  {
    nome: 'Básico (digite a resposta)',
    kind: 'normal',
    fields: [field('Frente', 0), field('Verso', 1)],
    templates: [tmpl('Cartão 1', 0, '{{Frente}}\n\n{{type:Verso}}', '{{Frente}}\n\n<hr id=answer>\n\n{{type:Verso}}')],
    css: BASIC_CSS,
  },
  {
    nome: 'Omissão de palavras',
    kind: 'cloze',
    fields: [field('Texto', 0), field('Extra', 1)],
    templates: [tmpl('Omissão', 0, '{{cloze:Texto}}', '{{cloze:Texto}}<br>\n{{Extra}}')],
    css: CLOZE_CSS,
  },
]

const GUID_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&()*+,-./:;<=>?@[]^_`{|}~'

export function newGuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(10))
  return Array.from(bytes, (b) => GUID_CHARS[b % GUID_CHARS.length]).join('')
}

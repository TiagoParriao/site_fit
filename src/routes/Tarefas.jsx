import { useEffect, useState, useCallback, useMemo } from 'react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../context/AuthContext'
import { todayISO, addDaysISO } from '../lib/dates'
import { PencilIcon, TrashIcon } from '../components/icons'

const COLUNAS = [
  { key: 'a_fazer', label: 'A fazer' },
  { key: 'fazendo', label: 'Fazendo' },
  { key: 'aguardando', label: 'Aguardando terceiro' },
  { key: 'feito', label: 'Feito' },
]

const AREAS_PADRAO = ['Advocacia', 'Loteamento', 'Hotel', 'Imobiliária', 'Pessoal']

// Quantos cartões a coluna "Feito" mostra antes do "ver todos" — ela só cresce.
const FEITO_LIMITE = 10

function formatPrazo(iso) {
  const [, m, d] = iso.split('-')
  return `${d}/${m}`
}

function prazoClasse(task, hoje) {
  if (!task.prazo || task.status === 'feito') return ''
  if (task.prazo < hoje) return ' task-prazo-atrasado'
  if (task.prazo === hoje) return ' task-prazo-hoje'
  return ''
}

function ordemNoFim(tasks, status) {
  const daColuna = tasks.filter((t) => t.status === status)
  return daColuna.length === 0 ? 0 : Math.max(...daColuna.map((t) => t.ordem)) + 1
}

// Entende "10/12", "10/12/2026", "10/12/26" e "2026-12-10". Sem ano, usa o ano
// atual — a não ser que a data já tenha passado há mais de 2 meses (aí é o ano
// que vem: em dezembro, "10/01" quer dizer janeiro seguinte).
function lerData(texto, hoje) {
  const iso = texto.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  const br = texto.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/)
  let ano, mes, dia
  if (iso) [, ano, mes, dia] = iso.map(Number)
  else if (br) {
    dia = Number(br[1])
    mes = Number(br[2])
    ano = br[3] ? Number(br[3].length === 2 ? `20${br[3]}` : br[3]) : null
  } else return null
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null
  const montar = (a) => `${a}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`
  if (ano) return montar(ano)
  const anoAtual = Number(hoje.slice(0, 4))
  const candidato = montar(anoAtual)
  return candidato < addDaysISO(hoje, -60) ? montar(anoAtual + 1) : candidato
}

// Uma tarefa por linha: "Título | Área | prazo | observação". Só o título é
// obrigatório; área e prazo podem vir em qualquer ordem depois dele.
// Marcadores de lista no começo ("- ", "• ", "1. ", "[ ] ") são ignorados.
function lerLista(texto, areas, hoje) {
  return texto
    .split('\n')
    .map((linha) => linha.replace(/^\s*(?:[-*•–]|\d+[.)]|\[[ xX]?\])\s*/, '').trim())
    .filter(Boolean)
    .map((linha) => {
      const [titulo, ...resto] = linha.split('|').map((p) => p.trim())
      const tarefa = { titulo, area: null, prazo: null, observacao: null }
      for (const parte of resto) {
        if (!parte) continue
        const data = !tarefa.prazo && lerData(parte, hoje)
        if (data) tarefa.prazo = data
        else if (!tarefa.area) tarefa.area = areas.find((a) => a.toLowerCase() === parte.toLowerCase()) ?? parte
        else tarefa.observacao = tarefa.observacao ? `${tarefa.observacao} | ${parte}` : parte
      }
      return tarefa
    })
    .filter((t) => t.titulo)
}

function TaskCard({ task, hoje, areas, onMove, onUpdate, onDelete, onDragStart, onDragEnd, onDropBefore, dragging }) {
  const [editing, setEditing] = useState(false)
  const [titulo, setTitulo] = useState(task.titulo)
  const [area, setArea] = useState(task.area ?? '')
  const [prazo, setPrazo] = useState(task.prazo ?? '')
  const [observacao, setObservacao] = useState(task.observacao ?? '')
  const [dropAlvo, setDropAlvo] = useState(false)

  const idx = COLUNAS.findIndex((c) => c.key === task.status)
  const anterior = COLUNAS[idx - 1]
  const proxima = COLUNAS[idx + 1]

  function abrirEdicao() {
    setTitulo(task.titulo)
    setArea(task.area ?? '')
    setPrazo(task.prazo ?? '')
    setObservacao(task.observacao ?? '')
    setEditing(true)
  }

  async function salvar(e) {
    e.preventDefault()
    if (!titulo.trim()) return
    await onUpdate(task.id, {
      titulo: titulo.trim(),
      area: area.trim() || null,
      prazo: prazo || null,
      observacao: observacao.trim() || null,
    })
    setEditing(false)
  }

  if (editing) {
    return (
      <form className="task-card task-card-editing" onSubmit={salvar}>
        <input value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Tarefa" required autoFocus />
        <input value={area} onChange={(e) => setArea(e.target.value)} placeholder="Área" list="task-areas" />
        <input type="date" value={prazo} onChange={(e) => setPrazo(e.target.value)} />
        <textarea value={observacao} onChange={(e) => setObservacao(e.target.value)} placeholder="Observação (opcional)" rows={3} />
        <div className="task-card-edit-actions">
          <button type="submit">Salvar</button>
          <button type="button" className="link-button" onClick={() => setEditing(false)}>
            Cancelar
          </button>
        </div>
        <datalist id="task-areas">
          {areas.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </form>
    )
  }

  return (
    <div
      className={`task-card${dragging ? ' task-card-dragging' : ''}${dropAlvo ? ' task-card-drop-before' : ''}${task.status === 'feito' ? ' task-card-feito' : ''}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', task.id)
        onDragStart(task.id)
      }}
      onDragEnd={onDragEnd}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setDropAlvo(true)
      }}
      onDragLeave={() => setDropAlvo(false)}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
        setDropAlvo(false)
        onDropBefore(task)
      }}
    >
      <div className="task-card-top">
        <span className="task-card-titulo">{task.titulo}</span>
        <span className="task-card-actions">
          <button type="button" className="icon-button" title="editar" onClick={abrirEdicao}>
            <PencilIcon size={14} />
          </button>
          <button type="button" className="icon-button" title="apagar" onClick={() => onDelete(task)}>
            <TrashIcon size={14} />
          </button>
        </span>
      </div>

      {task.observacao && <p className="task-card-obs">{task.observacao}</p>}

      <div className="task-card-bottom">
        <span className="task-card-meta">
          {task.area && <span className="task-area-chip">{task.area}</span>}
          {task.prazo && <span className={`task-prazo${prazoClasse(task, hoje)}`}>{formatPrazo(task.prazo)}</span>}
        </span>
        <span className="task-card-move">
          <button
            type="button"
            className="icon-button"
            title={anterior ? `mover para ${anterior.label}` : ''}
            disabled={!anterior}
            onClick={() => onMove(task, anterior.key)}
          >
            ◀
          </button>
          <button
            type="button"
            className="icon-button"
            title={proxima ? `mover para ${proxima.label}` : ''}
            disabled={!proxima}
            onClick={() => onMove(task, proxima.key)}
          >
            ▶
          </button>
        </span>
      </div>
    </div>
  )
}

export default function Tarefas() {
  const { user } = useAuth()
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [novoTitulo, setNovoTitulo] = useState('')
  const [novaArea, setNovaArea] = useState('')
  const [novoPrazo, setNovoPrazo] = useState('')

  const [filtroArea, setFiltroArea] = useState(null)
  const [draggingId, setDraggingId] = useState(null)
  const [colunaAlvo, setColunaAlvo] = useState(null)
  const [verTodosFeitos, setVerTodosFeitos] = useState(false)

  const [colarAberto, setColarAberto] = useState(false)
  const [textoLista, setTextoLista] = useState('')
  const [salvandoLista, setSalvandoLista] = useState(false)
  const [avisoLista, setAvisoLista] = useState('')

  const hoje = todayISO()

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('tasks').select('*').eq('user_id', user.id).order('ordem', { ascending: true })
    if (error) setError('Não foi possível carregar as tarefas. Confira se a tabela "tasks" já foi criada no Supabase.')
    else setTasks(data ?? [])
    setLoading(false)
  }, [user.id])

  useEffect(() => {
    load()
  }, [load])

  const areas = useMemo(() => {
    const usadas = tasks.map((t) => t.area).filter(Boolean)
    return [...new Set([...AREAS_PADRAO, ...usadas])]
  }, [tasks])

  const areasNoQuadro = useMemo(() => [...new Set(tasks.map((t) => t.area).filter(Boolean))].sort(), [tasks])

  const visiveis = filtroArea ? tasks.filter((t) => t.area === filtroArea) : tasks

  // Atualiza na tela na hora e grava em seguida; se o banco recusar, recarrega
  // pra tela voltar a mostrar o que de fato está salvo.
  async function patch(id, campos) {
    setError('')
    setTasks((prev) => prev.map((t) => (t.id === id ? { ...t, ...campos } : t)))
    const { error } = await supabase.from('tasks').update(campos).eq('id', id)
    if (error) {
      setError('Não foi possível salvar a alteração.')
      load()
    }
  }

  function camposDeStatus(task, status) {
    if (status === task.status) return {}
    return { status, concluida_em: status === 'feito' ? new Date().toISOString() : null }
  }

  async function handleAdd(e) {
    e.preventDefault()
    if (!novoTitulo.trim()) return
    setError('')
    const { data, error } = await supabase
      .from('tasks')
      .insert({
        user_id: user.id,
        titulo: novoTitulo.trim(),
        area: novaArea.trim() || null,
        prazo: novoPrazo || null,
        status: 'a_fazer',
        ordem: ordemNoFim(tasks, 'a_fazer'),
      })
      .select()
      .single()
    if (error) {
      setError('Não foi possível adicionar a tarefa.')
      return
    }
    setTasks((prev) => [...prev, data])
    setNovoTitulo('')
    setNovoPrazo('')
  }

  const listaLida = useMemo(() => lerLista(textoLista, areas, hoje), [textoLista, areas, hoje])

  async function handleAddLista(e) {
    e.preventDefault()
    if (listaLida.length === 0) return
    setError('')
    setAvisoLista('')
    setSalvandoLista(true)
    const inicio = ordemNoFim(tasks, 'a_fazer')
    const { data, error } = await supabase
      .from('tasks')
      .insert(listaLida.map((t, i) => ({ ...t, user_id: user.id, status: 'a_fazer', ordem: inicio + i })))
      .select()
    setSalvandoLista(false)
    if (error) {
      setError('Não foi possível adicionar a lista. Nada foi gravado; tente de novo.')
      return
    }
    setTasks((prev) => [...prev, ...data])
    setTextoLista('')
    setAvisoLista(`${data.length} ${data.length === 1 ? 'tarefa adicionada' : 'tarefas adicionadas'} em "A fazer".`)
  }

  function handleMove(task, status) {
    patch(task.id, { ...camposDeStatus(task, status), ordem: ordemNoFim(tasks, status) })
  }

  async function handleDelete(task) {
    if (!window.confirm(`Apagar a tarefa "${task.titulo}"?`)) return
    setError('')
    setTasks((prev) => prev.filter((t) => t.id !== task.id))
    const { error } = await supabase.from('tasks').delete().eq('id', task.id)
    if (error) {
      setError('Não foi possível apagar a tarefa.')
      load()
    }
  }

  // Enquanto um cartão está sendo arrastado, o navegador não rola a página com
  // a roda do mouse. Então a página rola sozinha quando o cartão chega perto da
  // borda de cima (logo abaixo do menu fixo) ou de baixo da tela — quanto mais
  // perto da borda, mais rápido.
  useEffect(() => {
    if (!draggingId) return
    const FAIXA = 110
    const VELOCIDADE_MAX = 22
    let mouseY = null
    let frame

    function aoArrastar(e) {
      mouseY = e.clientY
    }

    // Cartão arrastado para fora da janela: para de rolar.
    function aoSair(e) {
      if (!e.relatedTarget) mouseY = null
    }

    function rolar() {
      if (mouseY !== null) {
        const topo = (document.querySelector('.navbar')?.getBoundingClientRect().bottom ?? 0) + FAIXA
        const base = window.innerHeight - FAIXA
        if (mouseY < topo) window.scrollBy(0, -VELOCIDADE_MAX * Math.min(1, (topo - mouseY) / FAIXA))
        else if (mouseY > base) window.scrollBy(0, VELOCIDADE_MAX * Math.min(1, (mouseY - base) / FAIXA))
      }
      frame = requestAnimationFrame(rolar)
    }

    document.addEventListener('dragover', aoArrastar)
    document.addEventListener('dragleave', aoSair)
    frame = requestAnimationFrame(rolar)
    return () => {
      document.removeEventListener('dragover', aoArrastar)
      document.removeEventListener('dragleave', aoSair)
      cancelAnimationFrame(frame)
    }
  }, [draggingId])

  function endDrag() {
    setDraggingId(null)
    setColunaAlvo(null)
  }

  function dropNaColuna(status) {
    const task = tasks.find((t) => t.id === draggingId)
    endDrag()
    if (!task) return
    const outros = tasks.filter((t) => t.id !== task.id)
    patch(task.id, { ...camposDeStatus(task, status), ordem: ordemNoFim(outros, status) })
  }

  function dropAntesDe(alvo) {
    const task = tasks.find((t) => t.id === draggingId)
    endDrag()
    if (!task || task.id === alvo.id) return
    const coluna = tasks
      .filter((t) => t.status === alvo.status && t.id !== task.id)
      .sort((a, b) => a.ordem - b.ordem)
    const pos = coluna.findIndex((t) => t.id === alvo.id)
    const anterior = coluna[pos - 1]
    const ordem = anterior ? (anterior.ordem + alvo.ordem) / 2 : alvo.ordem - 1
    patch(task.id, { ...camposDeStatus(task, alvo.status), ordem })
  }

  return (
    <div className="page">
      <header className="route-header">
        <span>Organização</span>
        <h1>Tarefas</h1>
        <p>Seu quadro de tarefas. Arraste os cartões entre as colunas ou use as setas.</p>
      </header>

      <div className="finance-privacy-strip-real"><strong>✓ Suas tarefas são privadas.</strong><span>Nenhum membro do grupo consegue acessá-las.</span></div>

      <form className="card task-add-form" onSubmit={handleAdd}>
        <input value={novoTitulo} onChange={(e) => setNovoTitulo(e.target.value)} placeholder="Nova tarefa (ex: Ligar pro cartório)" required />
        <input value={novaArea} onChange={(e) => setNovaArea(e.target.value)} placeholder="Área" list="task-areas-add" />
        <input type="date" value={novoPrazo} onChange={(e) => setNovoPrazo(e.target.value)} title="Prazo (opcional)" />
        <button type="submit">Adicionar</button>
        <datalist id="task-areas-add">
          {areas.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </form>

      {colarAberto ? (
        <form className="card task-paste" onSubmit={handleAddLista}>
          <div className="task-paste-head">
            <h2>Colar lista</h2>
            <button type="button" className="link-button" onClick={() => setColarAberto(false)}>
              Fechar
            </button>
          </div>
          <p className="task-paste-help">
            Uma tarefa por linha. Se quiser, separe com <code>|</code> a área, o prazo e uma observação:{' '}
            <code>Protocolar contestação | Advocacia | 10/12</code>
          </p>
          <textarea
            value={textoLista}
            onChange={(e) => {
              setTextoLista(e.target.value)
              setAvisoLista('')
            }}
            placeholder={'Ligar pro cartório | Loteamento | 08/12\nRevisar contrato do hotel | Hotel\nComprar presente'}
            rows={8}
            aria-label="Lista de tarefas"
          />
          {listaLida.length > 0 && (
            <ul className="task-paste-preview">
              {listaLida.map((t, i) => (
                <li key={i}>
                  <span>{t.titulo}</span>
                  {t.area && <span className="task-area-chip">{t.area}</span>}
                  {t.prazo && <span className="task-prazo">{formatPrazo(t.prazo)}</span>}
                  {t.observacao && <span className="task-paste-obs">{t.observacao}</span>}
                </li>
              ))}
            </ul>
          )}
          <div className="task-paste-actions">
            <button type="submit" disabled={listaLida.length === 0 || salvandoLista}>
              {salvandoLista
                ? 'Adicionando...'
                : listaLida.length > 0
                  ? `Adicionar ${listaLida.length} ${listaLida.length === 1 ? 'tarefa' : 'tarefas'}`
                  : 'Adicionar'}
            </button>
            {avisoLista && <span className="task-paste-ok">✓ {avisoLista}</span>}
          </div>
        </form>
      ) : (
        <button type="button" className="link-button task-paste-open" onClick={() => setColarAberto(true)}>
          + Colar uma lista de tarefas
        </button>
      )}

      {error && <p className="error">{error}</p>}

      {areasNoQuadro.length > 0 && (
        <div className="section-tabs task-area-tabs">
          <button type="button" className={`section-tab${filtroArea === null ? ' active' : ''}`} onClick={() => setFiltroArea(null)}>
            Todas
          </button>
          {areasNoQuadro.map((a) => (
            <button key={a} type="button" className={`section-tab${filtroArea === a ? ' active' : ''}`} onClick={() => setFiltroArea(a)}>
              {a}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <p>Carregando...</p>
      ) : (
        <div className="task-board">
          {COLUNAS.map((col) => {
            const daColuna = visiveis.filter((t) => t.status === col.key).sort((a, b) => a.ordem - b.ordem)
            const isFeito = col.key === 'feito'
            const ordenada = isFeito
              ? [...daColuna].sort((a, b) => (b.concluida_em ?? '').localeCompare(a.concluida_em ?? ''))
              : daColuna
            const mostradas = isFeito && !verTodosFeitos ? ordenada.slice(0, FEITO_LIMITE) : ordenada

            return (
              <section
                key={col.key}
                className={`task-column task-column-${col.key}${colunaAlvo === col.key ? ' task-column-drop' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault()
                  if (colunaAlvo !== col.key) setColunaAlvo(col.key)
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) setColunaAlvo(null)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  dropNaColuna(col.key)
                }}
              >
                <header className="task-column-head">
                  <h2>{col.label}</h2>
                  <span className="task-column-count">{daColuna.length}</span>
                </header>

                <div className="task-column-body">
                  {mostradas.length === 0 && <p className="task-column-empty">Nenhuma tarefa</p>}
                  {mostradas.map((task) => (
                    <TaskCard
                      key={task.id}
                      task={task}
                      hoje={hoje}
                      areas={areas}
                      dragging={draggingId === task.id}
                      onDragStart={setDraggingId}
                      onDragEnd={endDrag}
                      onDropBefore={dropAntesDe}
                      onMove={handleMove}
                      onUpdate={patch}
                      onDelete={handleDelete}
                    />
                  ))}
                  {isFeito && ordenada.length > FEITO_LIMITE && (
                    <button type="button" className="link-button" onClick={() => setVerTodosFeitos((v) => !v)}>
                      {verTodosFeitos ? 'Mostrar só as últimas' : `Ver todas (${ordenada.length})`}
                    </button>
                  )}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}

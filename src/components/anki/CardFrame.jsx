import { useEffect, useMemo, useRef, useState } from 'react'

// O HTML do cartão vem de baralhos importados (às vezes de terceiros) e pode
// ter <script>. Por isso ele roda num iframe isolado: sem allow-same-origin,
// o script do cartão não enxerga a página do site nem a sessão de login.
// A conversa com a página acontece só por postMessage (altura, teclas,
// resposta digitada e áudio).

const PLAY_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='%23888' d='M8 5v14l11-7z'/%3E%3C/svg%3E"

function baseCss(dark) {
  return `
:where(html, body) { margin: 0; }
:where(body) {
  padding: 22px 16px 28px;
  overflow-wrap: break-word;
  font-family: arial, sans-serif;
  font-size: 20px;
  background: ${dark ? '#232428' : '#ffffff'};
  color: ${dark ? '#f4f1e9' : '#1f1f1f'};
}
img { max-width: 100%; height: auto; }
video { max-width: 100%; }
:where(hr#answer) { border: none; border-top: 1px solid rgba(128,128,128,.35); margin: 18px 0; }
input#typeans { width: 100%; box-sizing: border-box; font: inherit; padding: 8px 10px; margin-top: 10px; border-radius: 8px; border: 1px solid rgba(128,128,128,.5); }
code#typeans { display: inline-block; text-align: left; font-family: ui-monospace, monospace; font-size: .9em; }
.typeGood { background: #afa; color: #000; }
.typeBad { background: #faa; color: #000; }
.typeMissed { background: #ccc; color: #000; }
:where(.cloze) { font-weight: bold; color: blue; }
:where(.nightMode .cloze) { color: lightblue; }
.replay-button { display: inline-block; width: 38px; height: 38px; margin: 4px; border-radius: 50%;
  vertical-align: middle; background: rgba(128,128,128,.16) url("${PLAY_ICON}") center / 55% no-repeat; }
.replay-button:active { transform: scale(.94); }
a.hint { font-size: .8em; }
`
}

const BRIDGE = `
(function () {
  var post = function (m) { m.__anki = true; parent.postMessage(m, '*'); };
  var report = function () { post({ type: 'height', h: Math.ceil(document.documentElement.getBoundingClientRect().height) }); };
  if (window.ResizeObserver) new ResizeObserver(report).observe(document.documentElement);
  window.addEventListener('load', report);
  Array.prototype.forEach.call(document.images, function (img) { img.addEventListener('load', report); });
  report();

  document.addEventListener('keydown', function (e) {
    var t = e.target;
    var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
    if (typing && e.key !== 'Enter') return;
    if (typing) e.preventDefault();
    post({ type: 'key', key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey });
  });

  var input = document.getElementById('typeans');
  if (input && input.tagName === 'INPUT') {
    input.addEventListener('input', function () { post({ type: 'typed', value: input.value }); });
    setTimeout(function () { input.focus(); }, 60);
  }

  var audio = null;
  var playToken = 0;
  function playOne(el, token) {
    return new Promise(function (resolve) {
      if (token !== playToken) return resolve();
      if (el.dataset.sound) {
        if (audio) audio.pause();
        audio = new Audio(el.dataset.sound);
        audio.onended = resolve; audio.onerror = resolve;
        audio.play().catch(resolve);
      } else if (window.speechSynthesis) {
        var u = new SpeechSynthesisUtterance(el.dataset.ttsText);
        if (el.dataset.ttsLang) u.lang = el.dataset.ttsLang.replace('_', '-');
        u.onend = resolve; u.onerror = resolve;
        speechSynthesis.speak(u);
      } else resolve();
    });
  }
  function soundEls(onlyAnswer) {
    var list = Array.prototype.slice.call(document.querySelectorAll('[data-sound],[data-tts-text]'));
    var hr = document.getElementById('answer');
    if (onlyAnswer && hr) list = list.filter(function (el) { return hr.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING; });
    return list;
  }
  function stop() { playToken++; if (audio) audio.pause(); if (window.speechSynthesis) speechSynthesis.cancel(); }
  async function playAll(onlyAnswer) {
    stop();
    var token = playToken;
    var els = soundEls(onlyAnswer);
    for (var i = 0; i < els.length; i++) await playOne(els[i], token);
    if (token === playToken) post({ type: 'audioDone', count: els.length });
  }
  document.addEventListener('click', function (e) {
    var el = e.target.closest && e.target.closest('[data-sound],[data-tts-text]');
    if (!el) return;
    e.preventDefault(); stop(); playOne(el, playToken);
  });
  window.addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var d = e.data || {};
    if (d.type === 'play') playAll(Boolean(d.onlyAnswer));
    if (d.type === 'stop') stop();
  });
  post({ type: 'ready' });
})();
`

const MATHJAX = `<script>window.MathJax={tex:{inlineMath:[['\\\\(','\\\\)']],displayMath:[['\\\\[','\\\\]']]},svg:{fontCache:'global'}};</script><script async src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js"></script>`

function cardSrcDoc({ html, css, ord, dark }) {
  const needsMath = /\\\(|\\\[/.test(html)
  const body = `card card${(ord || 0) + 1}${dark ? ' nightMode night_mode' : ''}`
  return `<!doctype html><html class="${dark ? 'night-mode' : ''}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><base target="_blank"><style>${baseCss(
    dark
  )}</style><style>${css || ''}</style>${needsMath ? MATHJAX : ''}</head><body class="${body}"><div id="qa">${html}</div><script>${BRIDGE}</script></body></html>`
}

// onMessage recebe { type: 'key' | 'typed' | 'audioDone' | 'ready', ... }.
// playRequest: { onlyAnswer, token } — muda o token pra tocar de novo.
export default function CardFrame({ html, css, ord, onMessage, playRequest, minHeight = 160 }) {
  const ref = useRef(null)
  const [height, setHeight] = useState(minHeight)
  const [ready, setReady] = useState(false)
  const dark = useMemo(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false, [])
  const srcDoc = useMemo(() => cardSrcDoc({ html, css, ord, dark }), [html, css, ord, dark])
  const onMessageRef = useRef(onMessage)
  onMessageRef.current = onMessage

  useEffect(() => {
    setReady(false)
  }, [srcDoc])

  useEffect(() => {
    function handle(e) {
      if (!ref.current || e.source !== ref.current.contentWindow) return
      const d = e.data
      if (!d || !d.__anki) return
      if (d.type === 'height') setHeight(Math.max(minHeight, d.h))
      if (d.type === 'ready') setReady(true)
      onMessageRef.current?.(d)
    }
    window.addEventListener('message', handle)
    return () => window.removeEventListener('message', handle)
  }, [minHeight])

  useEffect(() => {
    if (!ready || !playRequest) return
    ref.current?.contentWindow?.postMessage({ type: 'play', onlyAnswer: playRequest.onlyAnswer }, '*')
  }, [ready, playRequest])

  return (
    <iframe
      ref={ref}
      className="anki-card-frame"
      title="Cartão"
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      allow="autoplay"
      srcDoc={srcDoc}
      style={{ height }}
    />
  )
}

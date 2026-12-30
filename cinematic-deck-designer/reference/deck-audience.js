/* ---------- audience copy: a built deck with everything of the presenter's removed ----------
   makeAudienceHTML(html, { media }) takes the full HTML of a deck built from the drop-in modules and returns one
   self-contained page: the animated slides, left and right only (arrow keys, two small buttons, swipe).
   Removed from the bytes, not hidden: notes (also in edit blocks and template copies), cue words, timings, the saved
   edit history (only what changes how a slide looks is kept), the editor, speaker view, voice, saving and live-audience
   code, and the live adapter's settings. A content policy stops the page from loading anything or opening a socket.
   It throws, and returns nothing, when it cannot be sure: run it again on the next deck without reading the output.

   media(path) returns a data: URL for a file beside the deck (audience-copy.js gives this); without it a deck that uses
   such files is refused.

   In a deck: paste this function unchanged beside deck-save.js, and the editor shows "Audience copy". From a shell:
   node audience-copy.js <deck.html>. Keep "}" at the start of a line only where the function ends, and never write a
   closing script tag in it. */
function makeAudienceHTML(html, opts = {}) {
  const fail = m => { throw new Error('Audience copy not made: ' + m); };
  const END = '<' + '/script>';
  const NOTES_EL = /<aside\b[^>]*\bclass\s*=\s*["'][^"']*(?<![\w-])notes(?![\w-])[^"']*["'][^>]*>[\s\S]*?<\/aside\s*>/gi;
  const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi;
  const MEDIA = 'mp4|webm|mov|m4v|mp3|m4a|wav|ogg|jpe?g|png|gif|webp|avif|svg|woff2?|ttf|otf|vtt';
  const external = v => /^(data:|blob:|https?:|mailto:|sms:|tel:|\/\/|#)/i.test(v) || v === '';
  const inline = path => { const d = opts.media && opts.media(path); if (!d) fail('this deck uses a file beside it (' + path + '). Make the copy with audience-copy.js from the deck\'s own folder.'); return d; };

  const markup = s => {
    s = s.replace(NOTES_EL, '').replace(/<meta\b[^>]*name\s*=\s*["']live-images["'][^>]*>/gi, '');
    return s.replace(/<[a-zA-Z][^>]*>/g, tag => tag
      .replace(/\sdata-cue\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(\s(?:src|poster|data-src)\s*=\s*)(["'])([^"']*)\2/gi, (m, a, q, v) => external(v) ? m : a + q + inline(v) + q));
  };
  const css = s => s.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, (m, q, v) => external(v.trim()) || !new RegExp('\\.(' + MEDIA + ')([?#].*)?$', 'i').test(v) ? m : 'url("' + inline(v.trim()) + '")');

  /* JSON blocks: no notes, cue words or timings at any depth; notes elements inside strings go too */
  const dropNotes = o => { if (typeof o === 'string') return /<aside\b/i.test(o) ? o.replace(NOTES_EL, '') : o; if (Array.isArray(o)) return o.map(dropNotes);
    if (o && typeof o === 'object') { const r = {}; for (const k in o) if (!/^(notes|cue|cues|timing)$/i.test(k)) r[k] = dropNotes(o[k]); return r; } return o; };
  /* the saved edits: only what changes how a slide looks. timing is written out so the deck never fills it from elsewhere */
  const looks = j => { const st = (j && (j.state || j)) || {}, slides = {};
    for (const id in st.slides || {}) { const sd = st.slides[id] || {}, keep = {};
      for (const k of ['els', 'img', 'names', 'speed']) if (sd[k] !== undefined) keep[k] = dropNotes(sd[k]);
      for (const k in keep.els || {}) if (typeof keep.els[k].html === 'string') keep.els[k].html = markup(keep.els[k].html);
      if (Object.keys(keep).length) slides[id] = keep; }
    return { stamp: '', state: { fx: Object.assign({}, st.fx || {}, { sound: false }), slides, timing: { wpm: 140, auto: false, over: {} } } }; };

  const STUB = { DeckUI: 'ui', Speaker: 'speaker', Editor: 'editor', Saver: 'saver', Live: 'live' };
  let sawUI = false;
  const script = js => {
    js = js.replace(/^function makeAudienceHTML\([\s\S]*?\n\}[ \t]*$/gm, '').replace(/^if \(typeof module !== 'undefined'\).*$/gm, '');
    for (const name in STUB) {
      const def = new RegExp('^function make' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}[ \\t]*$', 'm');
      let found = false;
      while (def.test(js)) { found = true; js = js.replace(def, () => '/*au*/ function make' + name + '(A) { return window.__audience.' + STUB[name] + '(A); }'); }
      if (found && name === 'DeckUI') sawUI = true;
      if (!found && new RegExp('\\bmake' + name + '\\(').test(js.replace(/\/\*[\s\S]*?\*\//g, ''))) fail('make' + name + ' is used but its module could not be found (not pasted unchanged?).');
    }
    /* the live adapter holds the relay, the room code and the presenter's hooks: the whole argument goes */
    js = js.replace(/^([ \t]*)((?:(?:const|let|var)\s+)?[\w.]+\s*=\s*)makeLive\(\{[ \t]*\n[\s\S]*?\n\1\}\)/gm, '$1$2makeLive({})')
      .replace(/(=\s*)makeLive\(\{.*\}\)(?=\s*;?[ \t]*$)/gm, '$1makeLive({})');
    try { new Function(js); } catch (e) { if (!/unsafe-eval|Content Security/i.test(e.message)) fail('a script no longer parses after removing the presenter modules (' + e.message + ').'); }
    const rel = js.match(new RegExp('["\'`]((?!data:|https?:|\\/\\/)[\\w .%-]+\\/[\\w .%\\/-]+\\.(' + MEDIA + '))["\'`]', 'i'));
    if (rel) fail('the deck\'s script names a file beside it (' + rel[1] + ').');
    return js;
  };

  /* ---- the player that replaces the presenter's controls (its source is copied into the page) ---- */
  const player = function () {
    const noop = () => undefined;
    const stub = base => new Proxy(base, { get: (t, k) => k in t ? t[k] : k === 'then' || typeof k === 'symbol' ? undefined : noop });
    const memory = () => { const m = new Map(); return { getItem: k => m.has(String(k)) ? m.get(String(k)) : null, setItem: (k, v) => { m.set(String(k), String(v)); }, removeItem: k => { m.delete(String(k)); }, clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
    const shadow = (k, v) => { try { Object.defineProperty(window, k, { configurable: true, get: () => v }); } catch (e) {} };
    shadow('localStorage', memory()); shadow('sessionStorage', memory());
    for (const k of ['indexedDB', 'WebSocket', 'EventSource', 'RTCPeerConnection', 'SpeechRecognition', 'webkitSpeechRecognition']) shadow(k, undefined);
    shadow('open', () => null);
    let A = null;
    const go = d => { if (!A || A.cur() < 0) return; if (d > 0) A.next(); else A.prev(); };
    window.__audience = {
      go, get adapter() { return A; },
      ui: a => { A = a; return stub({ cueWords: () => [], markCues: h => h, autoAt: () => null, buildAt: () => 0, spoken: () => '', norm: () => [], same: () => false, voiceOn: () => false, voice: false, notesOpen: false, black: () => false }); },
      speaker: () => stub({ open: false }),
      editor: () => stub({ on: false, sel: null, typing: null, inset: () => 0 }),
      saver: () => stub({ label: () => '', handle: null }),
      live: () => stub({ isRemote: false, open: false, heard: () => false, notesHTML: () => '', notesClick: () => false, info: () => ({}), qrSVG: () => '' })
    };
    /* registered first, in the capture phase: the deck's own key and pointer handlers never run */
    for (const t of ['keydown', 'keyup', 'keypress']) addEventListener(t, e => {
      e.stopImmediatePropagation();
      if (t !== 'keydown' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); go(e.key === 'ArrowRight' ? 1 : -1); wake(); }
    }, true);
    const free = e => e.target && e.target.closest && e.target.closest('#turn,#au-nav');
    for (const t of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'contextmenu', 'wheel']) addEventListener(t, e => {
      if (t === 'click') { const b = e.target.closest && e.target.closest('#au-nav button'); if (b) go(+b.dataset.d); }
      if (t === 'click') { const l = e.target.closest && e.target.closest('a[href]'); if (l) { if (/^https?:/i.test(l.href)) { l.setAttribute('target', '_blank'); l.setAttribute('rel', 'noopener noreferrer'); } else e.preventDefault(); } }
      if (!free(e) || e.target.closest('#au-nav')) e.stopImmediatePropagation();
    }, true);
    /* pinch or double-tap zooms the page and one finger then pans it; at normal size a sideways swipe changes slide.
       Links move with the page, so they stay where they are seen. A slide or build change goes back to normal size */
    const Z = { s: 1, x: 0, y: 0 };
    const zoomTo = (s, x, y) => { Z.s = Math.min(5, Math.max(1, s)); Z.x = Math.min(0, Math.max(innerWidth * (1 - Z.s), x)); Z.y = Math.min(0, Math.max(innerHeight * (1 - Z.s), y));
      const b = document.body; if (b) { b.style.transformOrigin = '0 0'; b.style.transform = Z.s > 1.001 ? 'translate(' + Z.x + 'px,' + Z.y + 'px) scale(' + Z.s + ')' : ''; } };
    let g = null, tapT = 0, tapX = 0, tapY = 0;
    const mid = e => { const [a, b] = e.touches; return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1, x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 }; };
    for (const t of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) addEventListener(t, e => {
      if (free(e)) return;
      e.stopImmediatePropagation();
      if (t === 'touchmove') e.preventDefault();
      if (t === 'touchcancel') { g = null; return; }
      if (e.touches.length === 2) { const m = mid(e);
        if (!g || !g.two) g = { two: 1, d: m.d, s: Z.s, px: (m.x - Z.x) / Z.s, py: (m.y - Z.y) / Z.s };
        else { const s = Math.min(5, Math.max(1, g.s * m.d / g.d)); zoomTo(s, m.x - g.px * s, m.y - g.py * s); }
        return; }
      const p = e.touches[0] || e.changedTouches[0];
      if (t === 'touchstart') { g = { x: p.clientX, y: p.clientY, zx: Z.x, zy: Z.y, moved: 0 }; wake(); }
      else if (t === 'touchmove' && g && !g.two) { const dx = p.clientX - g.x, dy = p.clientY - g.y; if (Math.hypot(dx, dy) > 10) g.moved = 1; if (Z.s > 1) zoomTo(Z.s, g.zx + dx, g.zy + dy); }
      else if (t === 'touchend' && g) {
        const G = g; if (!e.touches.length) g = null; if (G.two) return;
        const dx = p.clientX - G.x, dy = p.clientY - G.y;
        if (Math.hypot(dx, dy) < 12 && !G.moved) {
          if (e.target.closest && e.target.closest('a[href]')) return;
          const now = Date.now();
          if (now - tapT < 350 && Math.hypot(p.clientX - tapX, p.clientY - tapY) < 40) { tapT = 0; e.preventDefault(); if (Z.s > 1) zoomTo(1, 0, 0); else zoomTo(2.5, p.clientX * -1.5, p.clientY * -1.5); }
          else { tapT = now; tapX = p.clientX; tapY = p.clientY; }
        } else if (Z.s === 1 && Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.3) go(dx < 0 ? 1 : -1);
      }
    }, { capture: true, passive: false });
    for (const t of ['mousemove', 'pointermove']) addEventListener(t, () => wake(), { passive: true });
    let at = '';
    setInterval(() => { if (!A || A.cur() < 0) return; const now = A.cur() + ':' + A.step(); if (now !== at) { at = now; if (Z.s > 1) zoomTo(1, 0, 0); } }, 100);
    addEventListener('resize', () => zoomTo(1, 0, 0));
    let nav = null, idle = 0;
    function wake() { if (!nav) return; nav.classList.remove('au-idle'); clearTimeout(idle); idle = setTimeout(() => nav.classList.add('au-idle'), 2500); }
    addEventListener('DOMContentLoaded', () => {
      const st = document.createElement('style');
      st.textContent = 'html,body{touch-action:none;overscroll-behavior:none}#au-nav{position:fixed;right:max(10px,env(safe-area-inset-right));bottom:max(10px,env(safe-area-inset-bottom));z-index:2147483000;display:flex;align-items:center;gap:6px;font:600 13px/1 system-ui,sans-serif;transition:opacity .4s}' +
        '#au-nav button{width:44px;height:44px;border:1px solid rgba(255,255,255,.18);border-radius:12px;background:rgba(20,24,28,.62);color:#fff;font:500 22px/1 system-ui,sans-serif;cursor:pointer;touch-action:manipulation}#au-nav span{min-width:4.6em;text-align:center;padding:6px 8px;border-radius:8px;background:rgba(20,24,28,.62);color:#fff;font-variant-numeric:tabular-nums}#au-nav.au-idle{opacity:.22}';
      document.head.appendChild(st);
      nav = document.createElement('nav'); nav.id = 'au-nav'; nav.setAttribute('aria-label', 'Slides');
      nav.innerHTML = '<button type="button" data-d="-1" aria-label="Previous">\u2039</button><span aria-live="polite"></span><button type="button" data-d="1" aria-label="Next">\u203a</button>';
      document.documentElement.appendChild(nav); wake();
      setInterval(() => { if (!A || A.cur() < 0) return; const s = nav.querySelector('span'), t = (A.cur() + 1) + ' / ' + A.slides.length; if (s.textContent !== t) s.textContent = t; }, 200);
    });
  };

  /* ---- assemble ---- */
  let out = '', last = 0, m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(html))) {
    out += markup(html.slice(last, m.index)); last = TOKEN.lastIndex;
    if (!m[1]) continue;   /* a comment */
    const tag = m[1].toLowerCase(), attrs = m[2], body = m[3];
    if (tag === 'style') { out += '<style' + attrs + '>' + css(body) + '</style>'; continue; }
    if (/type\s*=\s*["']application\/(ld\+)?json["']/i.test(attrs)) {
      if (/\bid\s*=\s*["']deck-src["']/i.test(attrs)) continue;   /* the deck's own template, notes and all: only saving needs it */
      let j; try { j = JSON.parse(body); } catch (e) { fail('a JSON block in the deck could not be read.'); }
      const v = /\bid\s*=\s*["']deck-edits["']/i.test(attrs) ? looks(j) : dropNotes(j);
      out += '<script' + attrs + '>' + JSON.stringify(v).replace(/</g, '\\u003c') + END; continue;
    }
    if (/\bsrc\s*=/i.test(attrs)) fail('the deck loads a separate script file.');
    if (/^\s*window\.__deckSrc\s*=\s*document\.documentElement\.outerHTML;?\s*$/.test(body)) continue;
    out += '<script' + attrs + '>' + script(body) + END;
  }
  out += markup(html.slice(last));
  if (!sawUI) fail('this deck was not built with the drop-in modules (no makeDeckUI), so its controls cannot be replaced.');
  const head = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src data: blob:; worker-src blob:; form-action \'none\'; base-uri \'none\'">' +
    '<meta name="deck-audience" content="1"><script>(' + player.toString() + ')();' + END;
  const at = out.search(/<head[\s>]/i), end = at >= 0 ? out.indexOf('>', at) + 1 : (out.match(/^\s*<!doctype[^>]*>/i) || [''])[0].length;
  out = out.slice(0, end) + head + out.slice(end);

  /* ---- checks: any hit means no file ---- */
  const bare = out.replace(TOKEN, ' ');
  if (new RegExp(NOTES_EL.source, 'i').test(out)) fail('a notes block is still there.');
  if (/<[a-z][^>]*(?<![\w-])class\s*=\s*["'][^"']*(?<![\w-])notes(?![\w-])/i.test(bare)) fail('an element with the class "notes" that is not an aside is in the slides.');
  if (/<[a-z][^>]*\sdata-cue\s*=/i.test(bare)) fail('cue words are still in the slides.');
  if (/id=["']deck-src["']|new WebSocket\(|SpeechRecognition \|\||showSaveFilePicker\(|\brelay\s*:\s*["']https?:/.test(out)) fail('presenter or live-audience code is still there.');
  /* every sentence of every note, in any of the ways it may be written, must be gone unless a slide says it too */
  const unesc = t => t.replace(/\\u003c/g, '<').replace(/\\u003e/g, '>').replace(/\\n/g, '\n').replace(/\\"/g, '"');
  const notes = [];
  const gather = text => { for (const a of text.match(NOTES_EL) || []) notes.push(a); };
  gather(html); gather(unesc(html));
  const em = html.match(/<script[^>]*\bid=["']deck-edits["'][^>]*>([\s\S]*?)<\/script>/i);
  try { const j = JSON.parse(em[1]), st = j.state || j; for (const id in st.slides || {}) if (typeof st.slides[id].notes === 'string') notes.push(st.slides[id].notes); } catch (e) {}
  const plain = t => unesc(t).replace(/<a\b[^>]*>|<\/a>/gi, ' ');
  let edited = ''; try { const j = JSON.parse(em[1]), st = j.state || j; for (const id in st.slides || {}) for (const k in st.slides[id].els || {}) edited += ' ' + (st.slides[id].els[k].html || ''); } catch (e) {}
  const tight = t => plain(t).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ');   /* a sentence split by styling still counts as shown */
  const shownText = tight(html.replace(TOKEN, ' ').replace(NOTES_EL, ' ') + edited);
  const hay = [out, unesc(out)];
  const leaks = new Set();
  for (const n of notes) for (const part of plain(n).split(/<[^>]*>|\[[^\]]*\]|[\n|·]|(?<=[.?!])\s+/)) {
    const f = part.trim(); if (f.length < 32 || shownText.includes(tight(f)) || /^https?:/.test(f)) continue;
    if (hay.some(h => h.includes(f))) leaks.add(f.slice(0, 70));
  }
  if (leaks.size && !opts.allowShared) fail(leaks.size + ' note sentences are still in the file, for example "' + [...leaks][0] + '".');
  return out;
}
if (typeof module !== 'undefined') module.exports = makeAudienceHTML;

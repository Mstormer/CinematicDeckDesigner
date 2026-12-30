#!/usr/bin/env node
/* Audience copies of a built deck, without rebuilding it:  node audience-copy.js <deck.html> [options]
     --html | --pdf      only that one (default: both)
     --out <dir>         where to write (default: beside the deck)
     --split 4,21 | all | none
                         PDF: which slides get one page per build (default: those that hide or remove text or pictures as they build)
     --allow-shared      a sentence from the notes is also written by the slides' own script (read the message first)
   Writes "<deck name> - Audience.html" and "... - Audience.pdf". The deck itself is only read.
   The PDF needs Chrome and Playwright (npm i playwright, or set NODE_PATH to a node_modules that has it). */
const fs = require('fs'), path = require('path'), url = require('url'), os = require('os');
const makeAudienceHTML = require('./deck-audience.js');

const argv = process.argv.slice(2), opt = n => { const i = argv.indexOf(n); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
const flag = n => { const i = argv.indexOf(n); if (i < 0) return false; argv.splice(i, 1); return true; };
const outDir = opt('--out'), split = opt('--split'), wantHTML = flag('--html'), wantPDF = flag('--pdf'), allowShared = flag('--allow-shared');
const deck = argv[0];
if (!deck || argv.length > 1) { console.error('usage: node audience-copy.js <deck.html> [--html|--pdf] [--out dir] [--split list|all|none]'); process.exit(2); }
const dir = path.dirname(path.resolve(deck)), name = path.basename(deck).replace(/\.html?$/i, '');
const target = ext => path.join(outDir || dir, `${name} - Audience.${ext}`);
const TYPES = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/mp4', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', vtt: 'text/vtt' };
const used = new Map();
/* a file the deck names, inlined: only from the deck's own folder */
function media(rel) {
  const file = path.resolve(dir, decodeURIComponent(rel.split(/[?#]/)[0])), type = TYPES[path.extname(file).slice(1).toLowerCase()];
  if (!type || !file.startsWith(dir + path.sep) || !fs.existsSync(file)) return null;
  if (!used.has(file)) used.set(file, `data:${type};base64,${fs.readFileSync(file).toString('base64')}`);
  return used.get(file);
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const MB = b => (b / 1048576).toFixed(1) + ' MB';

/* the words a viewer can read on the current slide, and the links on it */
function lookAtSlide() {
  const A = window.__audience.adapter, s = A.slides[A.cur()], W = innerWidth, H = innerHeight, words = [], links = [];
  const seen = el => { let o = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === 'none') return false; o *= +c.opacity; if (e === el && c.visibility !== 'visible') return false; } return o > .12; };
  const onScreen = r => r.width > 1 && r.height > 1 && r.right > 2 && r.bottom > 2 && r.left < W - 2 && r.top < H - 2;
  const tw = document.createTreeWalker(s, NodeFilter.SHOW_TEXT), rg = document.createRange();
  let n; while ((n = tw.nextNode())) {
    const t = n.textContent.trim(), p = n.parentElement; if (!t || p.closest('script,style,title,desc,.notes')) continue;
    rg.selectNodeContents(n); if (![...rg.getClientRects()].some(onScreen) || !seen(p)) continue;
    words.push(...t.split(/\s+/));
  }
  /* pictures count like words: one that a later build replaces (and any lettering in it) would be lost from a single page */
  for (const m of s.querySelectorAll('img, video')) { const r = m.getBoundingClientRect(); if (r.width > 120 && onScreen(r) && seen(m)) words.push('picture:' + (m.currentSrc || m.src || '').slice(-48)); }
  for (const d of s.querySelectorAll('div, figure, span')) { const c = getComputedStyle(d); if (!c.backgroundImage.startsWith('url(')) continue; const r = d.getBoundingClientRect();   /* pictures painted as backgrounds (cropped panels) */
    if (r.width > 120 && onScreen(r) && seen(d)) words.push('picture:' + c.backgroundImage.slice(-48).replace(/\s/g, '') + c.backgroundPosition.replace(/\s/g, '') + d.className.toString().replace(/\s/g, '')); }
  for (const a of s.querySelectorAll('a[href]')) { const h = a.href || a.getAttribute('xlink:href') || ''; if (!/^https?:/.test(h) || !seen(a)) continue;
    for (const r of a.getClientRects()) if (onScreen(r)) links.push({ h, x: r.left, y: r.top, w: r.width, h2: r.height }); }
  return { words, links, running: document.getAnimations().filter(a => a.playState === 'running' && a.effect && isFinite(a.effect.getComputedTiming().endTime) && a.effect.getComputedTiming().endTime < 20000).length };
}
/* wait until the slide has finished building: no move playing, its animations done and its words unchanged */
async function settle(p) {
  const t0 = Date.now(); let last = '', same = 0, v;
  await p.waitForFunction(() => !window.__deck.busy, null, { timeout: 20000 });
  await sleep(1200);
  while (Date.now() - t0 < 16000) {
    v = await p.evaluate(lookAtSlide); const key = v.words.join(' ');
    same = key === last ? same + 1 : 0; last = key;
    if (same >= 3 && !v.running) break;
    await sleep(400);
  }
  return v;
}
/* true when a word readable before is gone (counted, so a repeated word that loses one copy counts) */
const lost = (before, after) => { const c = new Map(); after.forEach(w => c.set(w, (c.get(w) || 0) + 1)); return before.some(w => { const n = c.get(w) || 0; if (!n) return true; c.set(w, n - 1); return false; }); };

async function makePDF(htmlFile, out) {
  let chromium; try { ({ chromium } = require('playwright')); } catch (e) { try { ({ chromium } = require(require.resolve('playwright', { paths: [process.cwd()] }))); } catch (e2) { throw new Error('Playwright was not found. Set NODE_PATH to a node_modules folder that has it.'); } }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } }), p = await ctx.newPage(), errors = [];
    p.on('pageerror', e => errors.push(String(e)));
    await p.goto(url.pathToFileURL(htmlFile).href, { timeout: 120000 });
    await p.waitForFunction(() => window.__deck && window.__audience.adapter && window.__audience.adapter.cur() >= 0, null, { timeout: 60000 });
    await p.addStyleTag({ content: '#au-nav,#turn{display:none!important}*{cursor:none!important}' });
    const N = await p.evaluate(() => window.__audience.adapter.slides.length), pages = [], splitSlides = [];
    for (let i = 0; i < N; i++) {
      const max = await p.evaluate(i => window.__deck.maxStep(i), i), states = [];
      await p.evaluate(i => window.__deck.go(i, { instant: true, force: true }), i);
      for (let k = 0; k <= max; k++) {
        if (k) await p.evaluate(() => window.__deck.next());
        const v = await settle(p);
        const at = await p.evaluate(() => [window.__audience.adapter.cur(), window.__audience.adapter.step()]);
        if (at[0] !== i || at[1] !== k) throw new Error(`slide ${i + 1} build ${k}: the deck is at slide ${at[0] + 1} build ${at[1]}`);
        v.shot = await p.screenshot({ type: 'jpeg', quality: 80 }); states.push(v);
      }
      const hides = states.some((s, k) => states.slice(k + 1).some(t => lost(s.words, t.words)));
      const all = split === 'all' || (split && split !== 'none' ? split.split(',').map(Number).includes(i + 1) : split !== 'none' && hides);
      if (all && max) splitSlides.push(i + 1);
      for (const s of all ? states : [states[states.length - 1]]) pages.push({ ...s, slide: i + 1 });
      process.stdout.write(`\rPDF: slide ${i + 1}/${N}   `);
    }
    process.stdout.write('\n');
    const esc = t => t.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const doc = await ctx.newPage(), sheet = path.join(os.tmpdir(), `audience-pages-${process.pid}.html`);
    fs.writeFileSync(sheet, `<!doctype html><meta charset="utf-8"><title>${esc(name)}</title><style>@page{size:1920px 1080px;margin:0}html,body{margin:0}div{position:relative;width:1920px;height:1080px;overflow:hidden;break-after:page}div:last-child{break-after:auto}img{display:block;width:1920px;height:1080px}a{position:absolute;display:block}</style>` +
      pages.map(g => `<div><img src="data:image/jpeg;base64,${g.shot.toString('base64')}">${g.links.map(l => `<a href="${esc(l.h)}" style="left:${l.x}px;top:${l.y}px;width:${l.w}px;height:${l.h2}px"></a>`).join('')}</div>`).join(''));
    try {
      await doc.goto(url.pathToFileURL(sheet).href, { timeout: 120000 });
      await doc.pdf({ path: out, width: '1920px', height: '1080px', printBackground: true, timeout: 180000 });
    } finally { fs.unlinkSync(sheet); }
    fs.appendFileSync(out, '\n%deck-audience\n');
    console.log(`PDF  ${out}  (${pages.length} pages from ${N} slides, ${MB(fs.statSync(out).size)}; one page per build on slide${splitSlides.length === 1 ? '' : 's'} ${splitSlides.join(', ') || 'none'})`);
    fs.writeFileSync(path.join(os.tmpdir(), 'audience-pages.json'), JSON.stringify(pages.map(g => g.slide)));
    if (errors.length) console.log('Errors the deck reported while rendering:\n  ' + [...new Set(errors)].join('\n  '));
  } finally { await browser.close(); }
}

(async () => {
  const html = makeAudienceHTML(fs.readFileSync(deck, 'utf8'), { media, allowShared });
  const tmp = path.join(os.tmpdir(), `audience-${process.pid}.html`);
  if (!wantPDF || wantHTML) { fs.writeFileSync(target('html'), html); console.log(`HTML ${target('html')}  (${MB(Buffer.byteLength(html))}${used.size ? `, ${used.size} media files inside` : ''})`); }
  if (!wantHTML || wantPDF) { fs.writeFileSync(tmp, html); try { await makePDF(tmp, target('pdf')); } finally { fs.unlinkSync(tmp); } }
})().catch(e => { console.error(e.message); process.exit(1); });

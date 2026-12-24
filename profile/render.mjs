import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const HALF = 630;
const FULL = 1280;
const MONO = 0.6;

// Una sola gama: azul
const THEMES = {
  light: {
    name: 'light', bg: '#F7F9FE', border: '#D3DCF0', text: '#0B1B45', muted: '#56679A', panel: '#EDF1FA', glint: '#6F8BD0',
    shades: ['#E4E9F5', '#B8C6EA', '#6F8BD0', '#2B4A9B', '#1E40AF'],
    portrait: ['#DCE4F8', '#BECDF4', '#98B0EE', '#6E8EE6', '#4A6DD8', '#2E50BC', '#16308A'],
  },
  dark: {
    name: 'dark', bg: '#04070F', border: '#121C38', text: '#E6EDFF', muted: '#8796C2', panel: '#080D1C', glint: '#86AAFF',
    shades: ['#0C1530', '#142660', '#1D3A92', '#2650C4', '#3B6AF0'],
    portrait: ['#0E1A48', '#15276A', '#1D3894', '#264CBE', '#3263E6', '#5384F8', '#92B4FF'],
  },
};

const FONT_PATH = path.join(HERE, 'fonts', 'JetBrainsMono-Regular.ttf');

// ---- helpers ----
function r2(n) { return Math.round(n * 100) / 100; }
function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function textW(s, size) { return String(s ?? '').length * size * MONO; }
function cut(s, maxW, size) {
  s = String(s ?? '');
  if (textW(s, size) <= maxW) return s;
  const ell = '…';
  let out = '';
  for (const ch of s) {
    if (textW(out + ch + ell, size) > maxW) break;
    out += ch;
  }
  return out + ell;
}
function wrap(s, size, maxW, maxLines) {
  const words = String(s ?? '').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (textW(next, size) <= maxW) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      // word itself too long
      if (textW(w, size) > maxW) {
        let chunk = '';
        for (const ch of w) {
          if (textW(chunk + ch + '…', size) > maxW && chunk) {
            lines.push(chunk + '…');
            chunk = '';
          }
          chunk += ch;
        }
        cur = chunk;
      } else {
        cur = w;
      }
    }
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length > maxLines) lines.length = maxLines;
  // if there were leftover words, ellipsize last line
  const total = lines.join(' ');
  const original = words.join(' ');
  if (lines.length && total.length < original.length) {
    lines[lines.length - 1] = cut(lines[lines.length - 1], maxW, size);
  }
  return lines;
}
function delays(ms) {
  if (Array.isArray(ms)) return ` style="animation-delay:${ms.map((n) => `${n}ms`).join(',')}"`;
  return ` style="animation-delay:${ms}ms"`;
}
function hash7(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0).toString(16).padStart(8, '0')).slice(0, 7);
}
function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function rng(seedStr) {
  let s = fnv1a(String(seedStr)) || 1;
  return function () {
    // xorshift32
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17; s >>>= 0;
    s ^= s << 5; s >>>= 0;
    return (s >>> 0) / 4294967296;
  };
}
function sq(x, y, w, fill, opts = {}) {
  const h = opts.h ?? w;
  const rx = opts.rx ?? 2;
  const cls = opts.cls ? ` class="${esc(opts.cls)}"` : '';
  const delay = opts.delay != null ? (Array.isArray(opts.delay) ? delays(opts.delay) : delays(opts.delay)) : '';
  const stroke = opts.stroke ? ` stroke="${esc(opts.stroke)}" stroke-width="${opts.sw ?? 1}"` : '';
  const opacity = opts.opacity != null ? ` opacity="${opts.opacity}"` : '';
  const fillAttr = fill == null ? '' : ` fill="${esc(fill)}"`;
  const style = opts.style ? ` style="${esc(opts.style)}"` : '';
  const extra = opts.extra || '';
  return `<rect${cls} x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}"${fillAttr}${stroke}${opacity}${delay}${style}${extra}/>`;
}
function txt(x, y, text, opts = {}) {
  const size = opts.size ?? 14;
  const fill = opts.fill ?? '#000';
  const anchor = opts.anchor ? ` text-anchor="${esc(opts.anchor)}"` : '';
  const weight = opts.weight ? ` font-weight="${opts.weight}"` : '';
  const cls = opts.cls ? ` class="${esc(opts.cls)}"` : '';
  const delay = opts.delay != null ? (Array.isArray(opts.delay) ? delays(opts.delay) : delays(opts.delay)) : '';
  const ls = opts.ls != null ? ` letter-spacing="${opts.ls}"` : '';
  const opacity = opts.opacity != null ? ` opacity="${opts.opacity}"` : '';
  return `<text${cls} x="${r2(x)}" y="${r2(y)}" font-size="${size}" fill="${esc(fill)}"${anchor}${weight}${ls}${opacity}${delay}>${esc(text)}</text>`;
}

function normalizeConfig(cfg) {
  // support links as object (spec) or array (actual config)
  let links = cfg.links;
  if (Array.isArray(links)) {
    const out = {};
    for (const item of links) {
      if (!item || !item.key) continue;
      out[item.key] = item.url;
      out.__meta = out.__meta || {};
      out.__meta[item.key] = { label: item.label || item.key, icon: item.icon || item.key };
    }
    links = out;
  }
  return { ...cfg, links };
}

// ---- font ----
let fontBuf = null;
const fontCache = new Map();
async function loadFont() {
  if (!fontBuf) fontBuf = await readFile(FONT_PATH);
  return fontBuf;
}
async function fontFace(text) {
  const chars = [...new Set(String(text))].sort().join('');
  const key = chars;
  if (fontCache.has(key)) return fontCache.get(key);
  const buf = await loadFont();
  let sub;
  try {
    sub = await subsetFont(buf, chars || ' ', { targetFormat: 'woff2' });
  } catch {
    // fallback: include basic ascii
    sub = await subsetFont(buf, chars + ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:-/()@#', { targetFormat: 'woff2' });
  }
  const b64 = Buffer.from(sub).toString('base64');
  const css = `@font-face{font-family:JBM;src:url(data:font/woff2;base64,${b64}) format('woff2');font-style:normal;font-weight:400;font-display:block}`;
  fontCache.set(key, css);
  return css;
}

// ---- keyframes / css ----
const KEYFRAMES = `
@keyframes pop{0%{opacity:0;transform:scale(.2);animation-timing-function:cubic-bezier(.16,1,.3,1)}7%{opacity:1;transform:scale(1.12);animation-timing-function:cubic-bezier(.175,.885,.32,1.275)}13%{opacity:1;transform:scale(1)}88%{opacity:1;transform:scale(1);animation-timing-function:cubic-bezier(.4,0,1,1)}94%{opacity:0;transform:scale(.62)}100%{opacity:0;transform:scale(.2)}}
@keyframes drop{0%{opacity:0;transform:translateY(-26px);animation-timing-function:cubic-bezier(.16,1,.3,1)}8%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:translateY(-26px)}}
@keyframes flip{0%{opacity:0;transform:scaleX(.04);animation-timing-function:cubic-bezier(.16,1,.3,1)}7%{opacity:1;transform:scaleX(1)}88%{opacity:1;transform:scaleX(1);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:scaleX(.04)}}
@keyframes fade{0%{opacity:0;animation-timing-function:cubic-bezier(.2,0,0,1)}8%{opacity:1}88%{opacity:1;animation-timing-function:cubic-bezier(.4,0,1,1)}94%,100%{opacity:0}}
@keyframes row{0%{opacity:0;transform:translateY(14px);animation-timing-function:cubic-bezier(.16,1,.3,1)}8%{opacity:1;transform:translateY(0)}88%{opacity:1;transform:translateY(0);animation-timing-function:cubic-bezier(.4,0,1,1)}95%,100%{opacity:0;transform:translateY(14px)}}
`;

function baseCss() {
  return `text{font-family:JBM,ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre}` +
    `.pop,.drop,.flip,.fade,.row,.name,.noise,.sweep,.bar,.note,.line,.glint{transform-box:fill-box;transform-origin:center}` +
    KEYFRAMES +
    `@media (prefers-reduced-motion:reduce){.pop,.drop,.flip,.fade,.row,.glint,.name,.noise,.sweep,.bar,.note,.line{animation:none!important}}`;
}
function animCss(dur) {
  return `.pop{animation:pop ${dur}s linear infinite}.drop{animation:drop ${dur}s linear infinite}.flip{animation:flip ${dur}s linear infinite}.fade{animation:fade ${dur}s linear infinite}.row{animation:row ${dur}s linear infinite}`;
}

async function card(spec) {
  const { w, h, theme, body, css = '', label } = spec;
  const textContent = body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() + ' ' + (label || '');
  const face = await fontFace(textContent);
  // backwards: antes de su turno, cada elemento se queda en el fotograma 0 y no se ve armado
  const style = `<style>${face}${baseCss()}${css}.pop,.drop,.flip,.fade,.row,.noise,.line{animation-fill-mode:backwards}</style>`;
  const bg = `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="18" fill="${theme.bg}" stroke="${theme.border}" stroke-width="1"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label || '')}">\n${style}\n${bg}\n${body}\n</svg>\n`;
}

// ---- icons ----
const ICONS = new Map();
for (const [key, val] of Object.entries(simpleIcons)) {
  if (!key.startsWith('si') || !val || !val.path) continue;
  const title = val.title || key.slice(2);
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]/g, '');
  ICONS.set(slug, val);
}
// some common aliases
const ICON_ALIASES = {
  nextjs: 'nextdotjs',
  java: 'openjdk',
  'reactnative': 'react',
  reactnative: 'react',
  githubactions: 'githubactions',
  'githubactions': 'githubactions',
  scikitlearn: 'scikitlearn',
  huggingface: 'huggingface',
  jetpackcompose: 'jetpackcompose',
  postgresql: 'postgresql',
  nodejs: 'nodedotjs',
  'c++': 'cplusplus',
  'c#': 'csharp',
  vscode: 'visualstudiocode',
  'vs-code': 'visualstudiocode',
};

const LINE_ICONS = {
  mail: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="6.5" width="17" height="11" rx="1.5"/><path d="M3.5 6.8l8.5 6 8.5-6"/></g>`,
  email: (color) => LINE_ICONS.mail(color),
  reactnative: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="6.5" y="3.5" width="11" height="17" rx="2"/><path d="M10 17.5h4"/><circle cx="12" cy="8.5" r="1.2" fill="${esc(color)}" stroke="none"/></g>`,
  codex: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4.4 7.2 9.2 12l-4.8 4.8M12.6 17h7"/></g>`,
  linkedin: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M7.8 10.5v6M12 16.5v-6M12 13c0-3.4 4.5-3.4 4.5 0v3.5"/></g><circle cx="7.8" cy="7.6" r="1.2" fill="${esc(color)}"/>`,
  generic: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="4.5"/></g><rect x="9.5" y="9.5" width="5" height="5" rx="1" fill="${esc(color)}"/>`,
  web: (color) => `<g fill="none" stroke="${esc(color)}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.5 2.5 4 5.2 4 8.5s-1.5 6-4 8.5c-2.5-2.5-4-5.2-4-8.5s1.5-6 4-8.5z"/></g>`,
  portfolio: (color) => LINE_ICONS.web(color),
  portafolio: (color) => LINE_ICONS.web(color),
};

function iconSvg(name, x, y, size, color) {
  const raw = String(name || '').trim();
  const slug = raw.toLowerCase().replace(/[^a-z0-9]/g, '');
  const alias = ICON_ALIASES[slug] || slug;

  // specific line icons
  if (LINE_ICONS[alias]) {
    return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(size / 24)})">${LINE_ICONS[alias](color)}</g>`;
  }

  const si = ICONS.get(alias) || ICONS.get(slug);
  if (si) {
    return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(size / 24)})"><path d="${si.path}" fill="${esc(color)}"/></g>`;
  }

  // fallback generic line icon
  return `<g transform="translate(${r2(x)} ${r2(y)}) scale(${r2(size / 24)})">${LINE_ICONS.generic(color)}</g>`;
}

// ---- portrait ----
async function portraitLevels(file, cols = 40) {
  const abs = path.isAbsolute(file) ? file : path.join(ROOT, file);
  const meta = await sharp(abs).metadata();
  const rows = Math.max(1, Math.round((cols * (meta.height || 1)) / (meta.width || 1)));
  // keep alpha so we can detect cutout
  const { data, info } = await sharp(abs)
    .resize(cols, rows, { fit: 'fill' })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const ch = info.channels; // 4
  const total = cols * rows;
  const pixels = [];
  for (let i = 0; i < total; i++) {
    const idx = i * ch;
    const r = data[idx];
    const g = data[idx + 1];
    const b = data[idx + 2];
    const a = ch >= 4 ? data[idx + 3] : 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    pixels.push({ lum, a });
  }
  // tono por celda, con percentiles solo sobre lo que no es fondo
  const lums = pixels.filter((p) => p.a >= 128).map((p) => p.lum).sort((a, b) => a - b);
  const lo = lums[Math.floor((lums.length - 1) * 0.02)] ?? 0;
  const span = (lums[Math.floor((lums.length - 1) * 0.98)] ?? 255) - lo || 1;
  const grid = [];
  for (let y = 0; y < rows; y++) {
    grid.push(Array.from({ length: cols }, (_, x) => {
      const p = pixels[y * cols + x];
      if (p.a < 128) return null;
      const i = (y * cols + x) * ch;
      return { norm: Math.max(0, Math.min(1, (p.lum - lo) / span)), hex: '#' + data.subarray(i, i + 3).toString('hex') };
    }));
  }
  return { cols, rows, grid };
}

// ---- data ----
function sampleData(cfg) {
  const rand = rng('sample:' + (cfg.username || 'user'));
  const today = new Date();
  const days = [];
  // 371 days ending today
  for (let i = 370; i >= 0; i--) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    d.setUTCDate(d.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay(); // 0 Sun
    const weekend = dow === 0 || dow === 6;
    let count;
    if (weekend) {
      count = rand() < 0.62 ? 0 : 1 + Math.floor(rand() * 3);
    } else {
      count = rand() < 0.30 ? 0 : 1 + Math.floor(rand() * 7);
    }
    days.push({ date, count });
  }
  // plant a 27-day run starting at days.length - 47
  const runStart = Math.max(0, days.length - 47);
  for (let i = runStart; i < Math.min(days.length - 20, runStart + 27); i++) {
    days[i].count = Math.max(days[i].count, 1 + Math.floor(rand() * 5));
  }
  // plant a live 6-day run at the end
  for (let i = days.length - 6; i < days.length; i++) {
    days[i].count = Math.max(days[i].count, 1 + Math.floor(rand() * 6));
  }

  // rebuild weeks (Sun first)
  const weeks = [];
  let curWeek = [];
  // pad start to Sunday
  const firstDow = new Date(days[0].date + 'T00:00:00Z').getUTCDay();
  for (let i = 0; i < firstDow; i++) curWeek.push(null);
  for (const d of days) {
    const dow = new Date(d.date + 'T00:00:00Z').getUTCDay();
    if (dow === 0 && curWeek.length) {
      weeks.push(curWeek);
      curWeek = [];
    }
    curWeek.push(d);
  }
  if (curWeek.length) weeks.push(curWeek);

  const calWeeks = weeks.map((w) => w.filter(Boolean).map((d) => ({ date: d.date, count: d.count })));
  // compute streaks from days
  const streaks = computeStreaksFromDays(days);
  return {
    sample: true,
    followers: 4,
    repoCount: 10,
    stars: 17,
    commits: 486,
    pullRequests: 38,
    issues: 21,
    totalContributions: 612,
    languages: [
      { name: 'TypeScript', size: 412000 },
      { name: 'CSS', size: 96000 },
      { name: 'JavaScript', size: 74000 },
      { name: 'HTML', size: 38000 },
      { name: 'Python', size: 12000 },
      { name: 'Shell', size: 4000 },
    ],
    repos: [],
    calendar: { weeks: calWeeks },
    streaks,
  };
}

function computeStreaksFromDays(days) {
  let longest = { days: 0, start: null, end: null };
  let run = { days: 0, start: null, end: null };
  for (const d of days) {
    if (d.count > 0) {
      if (run.days === 0) run.start = d.date;
      run.days += 1;
      run.end = d.date;
      if (run.days > longest.days) longest = { ...run };
    } else {
      run = { days: 0, start: null, end: null };
    }
  }
  let current = { days: 0, start: null, end: null };
  let i = days.length - 1;
  if (i >= 0 && days[i].count === 0) i -= 1;
  for (; i >= 0; i--) {
    const d = days[i];
    if (d.count > 0) {
      current.days += 1;
      current.end = current.end || d.date;
      current.start = d.date;
    } else break;
  }
  if (current.days === 0) current = { days: 0, start: null, end: null };
  return { current, longest };
}

async function loadData(cfg) {
  const file = path.join(HERE, 'data', 'github.json');
  try {
    await access(file);
    const data = JSON.parse(await readFile(file, 'utf8'));
    if (!data.calendar?.weeks?.length) throw new Error('calendar missing');
    // override project languages from live repo data
    if (Array.isArray(data.repos) && Array.isArray(cfg.projects)) {
      for (const project of cfg.projects) {
        const r = data.repos.find((x) => x && x.name && project.name && x.name.toLowerCase() === project.name.toLowerCase());
        if (r && r.language) project.language = r.language;
      }
    }
    return { ...data, sample: false };
  } catch {
    console.log('No usable profile/data/github.json — using sample data.');
    return sampleData(cfg);
  }
}

// ---- pixel font for header name ----
const PIXEL = {
  A:["01110","10001","10001","11111","10001","10001","10001"],
  B:["11110","10001","10001","11110","10001","10001","11110"],
  C:["01110","10001","10000","10000","10000","10001","01110"],
  D:["11110","10001","10001","10001","10001","10001","11110"],
  E:["11111","10000","10000","11110","10000","10000","11111"],
  F:["11111","10000","10000","11110","10000","10000","10000"],
  G:["01110","10001","10000","10111","10001","10001","01110"],
  H:["10001","10001","10001","11111","10001","10001","10001"],
  I:["11111","00100","00100","00100","00100","00100","11111"],
  J:["00111","00010","00010","00010","10010","10010","01100"],
  K:["10001","10010","10100","11000","10100","10010","10001"],
  L:["10000","10000","10000","10000","10000","10000","11111"],
  M:["10001","11011","10101","10101","10001","10001","10001"],
  N:["10001","11001","10101","10011","10001","10001","10001"],
  O:["01110","10001","10001","10001","10001","10001","01110"],
  P:["11110","10001","10001","11110","10000","10000","10000"],
  Q:["01110","10001","10001","10001","10101","10010","01101"],
  R:["11110","10001","10001","11110","10100","10010","10001"],
  S:["01111","10000","10000","01110","00001","00001","11110"],
  T:["11111","00100","00100","00100","00100","00100","00100"],
  U:["10001","10001","10001","10001","10001","10001","01110"],
  V:["10001","10001","10001","10001","10001","01010","00100"],
  W:["10001","10001","10001","10101","10101","11011","10001"],
  X:["10001","10001","01010","00100","01010","10001","10001"],
  Y:["10001","10001","01010","00100","00100","00100","00100"],
  Z:["11111","00001","00010","00100","01000","10000","11111"],
  '0':["01110","10001","10011","10101","11001","10001","01110"],
  '1':["00100","01100","00100","00100","00100","00100","01110"],
  '2':["01110","10001","00001","00110","01000","10000","11111"],
  '3':["11110","00001","00001","01110","00001","00001","11110"],
  '4':["00010","00110","01010","10010","11111","00010","00010"],
  '5':["11111","10000","11110","00001","00001","10001","01110"],
  '6':["01110","10000","10000","11110","10001","10001","01110"],
  '7':["11111","00001","00010","00100","01000","01000","01000"],
  '8':["01110","10001","10001","01110","10001","10001","01110"],
  '9':["01110","10001","10001","01111","00001","00001","01110"],
  ' ':["00000","00000","00000","00000","00000","00000","00000"],
  '.':["00000","00000","00000","00000","00000","00110","00110"],
  '-':["00000","00000","00000","11111","00000","00000","00000"],
  '_':["00000","00000","00000","00000","00000","00000","11111"],
  '/':["00001","00010","00010","00100","01000","01000","10000"],
  ':':[ "00000","00110","00110","00000","00110","00110","00000"],
  '#':["01010","11111","01010","01010","11111","01010","00000"],
  '@':["01110","10001","10111","10101","10111","10000","01110"],
  '>':["01000","00100","00010","00001","00010","00100","01000"],
  '<':["00010","00100","01000","10000","01000","00100","00010"],
  '!':["00100","00100","00100","00100","00100","00000","00100"],
  '?':["01110","10001","00010","00100","00100","00000","00100"],
  '+':["00000","00100","00100","11111","00100","00100","00000"],
  '%':["11001","11010","00100","00100","01011","10011","00000"],
};
function glyphFor(ch) {
  return PIXEL[ch] || PIXEL[ch.toUpperCase()] || PIXEL['?'];
}

// ---- card builders ----
function sampleBadge(theme, x, y) {
  const label = 'Datos de muestra';
  const w = textW(label, 10) + 18;
  const bx = x - w;
  const by = y - 13;
  return `<g class="fade" opacity="1"${delays(400)}>` +
    sq(bx, by, w, theme.panel, { rx: 6, h: 20, stroke: theme.border, sw: 1 }) +
    txt(x - w / 2, y + 1, label, { size: 10, fill: theme.muted, anchor: 'middle' }) +
    `</g>`;
}

async function headerCard(theme, cfg) {
  const D = 12;
  const W = FULL;
  const H = 420;
  const photoPath = cfg.photo || 'profile/assets/photo.png';
  const { cols: pcols, rows: prows, grid } = await portraitLevels(photoPath, 72);

  const cell = 312 / 72;
  const pad = 0.67;
  const px = 40;
  const py = 15;
  const rx = 1.1;

  let body = '';
  const jitter = rng('portrait:' + cfg.username);
  for (let y = 0; y < prows; y++) {
    for (let x = 0; x < pcols; x++) {
      const c = grid[y][x];
      if (c == null) continue; // fondo recortado
      const color = cfg.portrait === 'color' ? c.hex : theme.portrait[Math.round((theme.name === 'dark' ? c.norm : 1 - c.norm) * 6)];
      const dist = Math.hypot(x / pcols - 0.5, (y / prows - 0.45) * 1.25);
      body += sq(px + x * cell, py + y * cell, cell - pad, color, { rx, cls: 'pop', delay: Math.round(dist * 1300 + jitter() * 550) });
    }
  }

  // name pixel font
  const name = String(cfg.name || cfg.fullName || 'USER').slice(0, 12).toUpperCase();
  const glyphCols = name.length * 6 - 1;
  const avail = W - 440 - 40;
  const ncell = Math.min(18, Math.floor(avail / glyphCols));
  const nx = 440;
  const ny = 92;
  const squareSize = ncell - 2.2;
  const nRx = 2.2;
  const rand = rng('graph:' + (cfg.username || name));

  // ruido: cada cuadro entra en su momento; cada columna se apaga de izquierda a derecha
  for (let c = 0; c < glyphCols; c++) {
    let g = `<g class="noise" opacity="0"${delays(c * 45)}>`;
    for (let row = 0; row < 7; row++) {
      const shade = theme.shades[1 + Math.floor(rand() * 4)];
      g += sq(nx + c * ncell, ny + row * ncell, squareSize, shade, { rx: nRx, cls: 'pop', delay: Math.round(rand() * 1100) });
    }
    body += g + `</g>`;
  }

  // letras
  let colIndex = 0;
  for (let i = 0; i < name.length; i++) {
    const glyph = glyphFor(name[i]);
    for (let gc = 0; gc < 5; gc++) {
      let g = `<g class="fade"${delays(1500 + colIndex * 45)} fill="${theme.shades[4]}">`;
      for (let row = 0; row < 7; row++) {
        if (glyph[row][gc] === '1') g += sq(nx + colIndex * ncell, ny + row * ncell, squareSize, null, { rx: nRx });
      }
      body += g + `</g>`;
      colIndex++;
    }
    if (i < name.length - 1) colIndex++;
  }

  // role and location
  const role = cut(cfg.role || '', 780, 22);
  const location = String(cfg.location || '');
  body += txt(440, 244, cfg.fullName || '', { size: 34, fill: theme.text, weight: 700, cls: 'fade', delay: 2700 });
  body += txt(440, 294, role, { size: 22, fill: theme.text, cls: 'fade', delay: 2900 });
  body += txt(440, 328, location, { size: 17, fill: theme.muted, cls: 'fade', delay: 3050 });

  const css = animCss(D) +
    `.noise{animation:noise ${D}s linear infinite}` +
    `@keyframes noise{0%{opacity:1}14%{opacity:1}19%,94%{opacity:0}100%{opacity:1}}`;

  return {
    name: 'header',
    w: W,
    h: H,
    theme,
    body,
    css,
    label: `${cfg.fullName} (${name}) — ${role}, ${location}`,
  };
}

async function aboutCard(theme, cfg) {
  const D = 11;
  const W = FULL;
  const H = 320;
  const commits = (cfg.about || []).slice(0, 5);
  let body = '';
  body += txt(40, 52, 'git log --graph --oneline', { size: 15, fill: theme.muted });
  body += `<line x1="40" y1="70" x2="${W - 40}" y2="70" stroke="${theme.border}" stroke-width="1"/>`;

  const top = 100;
  const step = 56;
  const lineX = 52;
  if (commits.length) {
    const firstY = top - 6;
    const lastY = top + (commits.length - 1) * step - 6;
    const len = Math.max(0, lastY - firstY);
    body += `<line class="line" x1="${lineX}" y1="${firstY}" x2="${lineX}" y2="${lastY}" stroke="${theme.shades[1]}" stroke-width="2" stroke-linecap="round"/>`;
    // draw keyframe uses LEN
    var drawCss = `@keyframes draw{0%{stroke-dashoffset:${len};animation-timing-function:cubic-bezier(.16,1,.3,1)}14%{stroke-dashoffset:0}88%{stroke-dashoffset:0;animation-timing-function:cubic-bezier(.4,0,1,1)}94%,100%{stroke-dashoffset:${len}}}` +
      `.line{stroke-dasharray:${len};stroke-dashoffset:0;animation:draw ${D}s linear infinite}`;
  } else {
    var drawCss = '';
  }

  commits.forEach((c, i) => {
    const y = top + i * step;
    const delay = 320 + i * 140;
    const hash = hash7(String(c.message || ''));
    const message = cut(String(c.message || ''), 780, 17);
    const date = String(c.date || '');
    body += `<g class="row"${delays(delay)}>`;
    body += sq(lineX - 4.5, y - 6 - 4.5, 9, theme.shades[4], { rx: 2 });
    body += txt(76, y, hash, { size: 15, fill: theme.shades[4] });
    if (i === 0) body += txt(160, y, '(HEAD -> main)', { size: 14, fill: theme.muted });
    body += txt(310, y, message, { size: 17, fill: theme.text });
    if (date) body += txt(W - 40, y, date, { size: 14, fill: theme.muted, anchor: 'end' });
    body += `</g>`;
  });

  const css = animCss(D) + drawCss;
  return { name: 'about', w: W, h: H, theme, body, css, label: 'Sobre mi — trabajo reciente como git log graph' };
}

async function stackCard(theme, cfg) {
  const D = 12;
  const W = FULL;
  const items = (cfg.stack || []).slice(0, 16);
  const pad = 36;
  const gap = 12;
  const cols = 8;
  const tileW = (W - pad * 2 - gap * (cols - 1)) / cols;
  const tileH = 112;
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const H = pad * 2 + rows * tileH + (rows - 1) * gap;
  let body = '';

  items.forEach((item, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (tileW + gap);
    const y = pad + row * (tileH + gap);
    const delay = 120 + i * 70;
    body += `<g class="flip"${delays(delay)}>`;
    body += sq(x, y, tileW, theme.panel, { rx: 14, h: tileH, stroke: theme.border, sw: 1 });
    body += iconSvg(item, x + (tileW - 26) / 2, y + 24, 26, theme.text);
    body += txt(x + tileW / 2, y + 86, cut(item, tileW - 16, 13), { size: 13, fill: theme.muted, anchor: 'middle' });
    body += `</g>`;
  });

  const css = animCss(D);
  return { name: 'stack', w: W, h: H, theme, body, css, label: `Stack — ${items.length} herramientas` };
}

async function statsCard(theme, cfg, data) {
  const D = 11;
  const W = HALF;
  const H = 320;
  let body = '';
  body += txt(28, 40, 'Estadísticas GitHub · últimos 12 meses', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - 28, 40);

  const items = [
    { label: 'commits', value: data.commits || 0 },
    { label: 'PRs', value: data.pullRequests || 0 },
    { label: 'issues', value: data.issues || 0 },
    { label: 'estrellas', value: data.stars || 0 },
    { label: 'repos', value: data.repoCount || 0 },
  ];
  const max = Math.max(1, ...items.map((it) => it.value));
  const blocksFor = (v) => {
    if (max <= 0) return 1;
    return Math.max(1, Math.round((Math.log10(v + 1) / Math.log10(max + 1)) * 9));
  };
  const colW = (W - 56) / items.length;
  const blockW = 46;
  const blockH = 13;
  const pitch = 17;
  const bottom = 268;

  items.forEach((it, i) => {
    const cx = 28 + i * colW + colW / 2;
    const bx = cx - blockW / 2;
    const n = blocksFor(it.value);
    for (let b = 0; b < n; b++) {
      const y = bottom - (b + 1) * pitch;
      const delay = 200 + i * 80 + b * 45;
      body += sq(bx, y, blockW, theme.shades[4], { rx: 3, h: blockH, cls: 'drop', delay });
    }
    const topY = bottom - n * pitch - 12;
    const labelDelay = 200 + i * 80 + n * 45 + 120;
    body += txt(cx, topY, String(it.value), { size: 24, fill: theme.text, weight: 700, anchor: 'middle', cls: 'fade', delay: labelDelay });
    body += txt(cx, bottom + 26, it.label, { size: 12, fill: theme.muted, anchor: 'middle', cls: 'fade', delay: labelDelay });
  });

  const values = items.map((it) => `${it.value} ${it.label}`).join(', ');
  const css = animCss(D);
  return { name: 'stats', w: W, h: H, theme, body, css, label: `Estadísticas — ${values}` };
}

async function languagesCard(theme, cfg, data) {
  const D = 11;
  const W = HALF;
  const H = 320;
  let body = '';
  body += txt(28, 38, 'Lenguajes · sin HTML, CSS ni notebooks', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - 28, 38);

  const total = (data.languages || []).reduce((a, l) => a + (l.size || 0), 0) || 1;
  const ranked = (data.languages || []).map((l) => ({ name: l.name, pct: (l.size / total) * 100 }));
  const top = ranked.slice(0, 4);
  const restPct = ranked.slice(4).reduce((a, r) => a + r.pct, 0);
  if (restPct > 0.5) top.push({ name: 'otros', pct: restPct, other: true });

  // build legend shades
  const legend = top.map((item, i) => ({
    ...item,
    shade: item.other ? theme.muted : theme.shades[Math.min(4, i + 1)],
  }));

  // grid 10x10
  const gx0 = 28;
  const gy0 = 64;
  const pitch = 24;
  const size = 19.5;
  // determine shade per cell
  const cum = [];
  let acc = 0;
  for (const l of legend) {
    acc += l.pct;
    cum.push(acc);
  }
  // normalize to 100
  const totalPct = cum.length ? cum[cum.length - 1] : 0;
  for (let i = 0; i < cum.length; i++) cum[i] = (cum[i] / (totalPct || 1)) * 100;

  function shadeForIndex(i) {
    for (let j = 0; j < cum.length; j++) {
      if (i < Math.round(cum[j])) return legend[j].shade;
    }
    return legend.length ? legend[legend.length - 1].shade : theme.shades[0];
  }

  for (let i = 0; i < 100; i++) {
    const r = Math.floor(i / 10);
    const c = i % 10;
    const color = shadeForIndex(i);
    const delay = 260 + i * 12;
    body += sq(gx0 + c * pitch, gy0 + r * pitch, size, color, { rx: 3, cls: 'pop', delay });
  }

  // legend
  const lx = 300;
  legend.forEach((l, i) => {
    const y = 80 + i * 27;
    body += sq(lx, y - 11, 12, l.shade, { rx: 2.5 });
    body += txt(lx + 20, y, cut(l.name, 190, 13), { size: 13, fill: theme.text });
    body += txt(W - 28, y, `${l.pct.toFixed(1)}%`, { size: 12, fill: theme.muted, anchor: 'end' });
  });

  const labelParts = legend.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(', ');
  const css = animCss(D);
  return { name: 'languages', w: W, h: H, theme, body, css, label: `Lenguajes — ${labelParts}` };
}

async function streakCard(theme, cfg, data) {
  const D = 12, W = FULL, H = 300;
  const weeks = data.calendar.weeks.slice(-53);
  const all = weeks.flat();
  const { current, longest } = data.streaks;
  const total = data.totalContributions || all.reduce((a, d) => a + d.count, 0);
  const max = Math.max(1, ...all.map((d) => d.count));
  const step = 22, size = 17, x0 = (W - weeks.length * step) / 2, y0 = 62;
  let body = txt(40, 38, 'Contribuciones · último año', { size: 13, fill: theme.muted });
  if (data.sample) body += sampleBadge(theme, W - 40, 38);
  let lit = 0;
  weeks.forEach((week, i) => {
    let col = `<g class="pop"${delays(i * 18)}>`;
    let glow = '';
    for (const d of week) {
      const row = new Date(d.date + 'T00:00:00Z').getUTCDay();
      const x = x0 + i * step, y = y0 + row * step;
      const level = d.count ? Math.min(4, Math.ceil((d.count / max) * 4)) : 0;
      col += sq(x, y, size, theme.shades[level], { rx: 3 });
      if (longest.start && d.date >= longest.start && d.date <= longest.end) {
        glow += sq(x, y, size, 'none', { rx: 3, stroke: theme.glint, sw: 2, cls: 'fade', delay: 1400 + lit++ * 60 });
      }
    }
    body += col + '</g>' + glow;
  });
  const range = (s) => (s.start ? `${s.start} → ${s.end}` : '—');
  [['contribuciones', total, ''], ['racha actual (días)', current.days, range(current)], ['racha más larga (días)', longest.days, range(longest)]]
    .forEach(([label, value, sub], i) => {
      const x = 220 + i * 420;
      body += `<g class="fade"${delays(1200 + i * 150)}>` +
        txt(x, 246, String(value), { size: 26, fill: theme.text, weight: 700, anchor: 'middle' }) +
        txt(x, 266, label, { size: 12, fill: theme.muted, anchor: 'middle' }) +
        txt(x, 283, sub, { size: 11, fill: theme.muted, anchor: 'middle' }) + '</g>';
    });
  return { name: 'streak', w: W, h: H, theme, body, css: animCss(D), label: `${total} contribuciones en el último año; racha actual ${current.days} días, más larga ${longest.days} días` };
}

async function headingCard(theme) {
  let body = txt(40, 70, 'gh repo list --pinned', { size: 22, fill: theme.muted });
  body += txt(40, 100, 'Proyectos', { size: 15, fill: theme.text, weight: 700 });
  for (let i = 0; i < 20; i++) body += sq(700 + i * 27, 50, 20, theme.shades[i % 5], { rx: 4, cls: 'pop', delay: 200 + i * 40 });
  return { name: 'projects', w: FULL, h: 120, theme, body, css: animCss(10), label: 'Proyectos' };
}

async function projectCard(theme, p, i) {
  let body = sq(28, 30, 16, theme.shades[4], { rx: 4, cls: 'pop', delay: 200 });
  body += txt(56, 44, cut(p.name, HALF - 90, 20), { size: 20, fill: theme.text, weight: 700 });
  wrap(p.description, 14, HALF - 56, 3).forEach((line, n) => {
    body += txt(28, 82 + n * 24, line, { size: 14, fill: theme.muted, cls: 'row', delay: 320 + n * 110 });
  });
  body += sq(28, 164, 11, theme.shades[3], { rx: 3 }) + txt(48, 174, p.language || '', { size: 13, fill: theme.text });
  return { name: `project-${i + 1}`, w: HALF, h: 200, theme, body, css: animCss(10), label: `${p.name}: ${p.description}` };
}

async function linkCard(theme, link) {
  const body = sq(1, 1, 298, theme.panel, { h: 128, rx: 18, stroke: theme.border }) +
    `<g class="pop"${delays(200)}>${iconSvg(link.icon || link.key, 133, 30, 34, theme.shades[4])}</g>` +
    txt(150, 102, link.label, { size: 16, fill: theme.text, anchor: 'middle' });
  return { name: `link-${link.key}`, w: 300, h: 130, theme, body, css: animCss(9), label: link.label };
}

async function footerCard(theme, cfg) {
  let body = txt(40, 56, '$ git push origin main', { size: 18, fill: theme.text });
  for (let i = 0; i < 46; i++) body += sq(40 + i * 26.1, 78, 19, theme.shades[1 + (i % 4)], { rx: 3, cls: 'pop', delay: i * 30 });
  body += txt(40, 130, 'Everything up-to-date', { size: 14, fill: theme.muted, cls: 'fade', delay: 1700 });
  return { name: 'footer', w: FULL, h: 150, theme, body, css: animCss(10), label: 'git push origin main: todo al día' };
}

function picture(name, alt, width, href) {
  const img = `<picture><source media="(prefers-color-scheme: light)" srcset="profile/cards/${name}-light.svg"><img src="profile/cards/${name}-dark.svg" alt="${esc(alt)}" width="${width}"></picture>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

async function main() {
  const cfg = JSON.parse(await readFile(path.join(HERE, 'config.json'), 'utf8'));
  const data = await loadData(cfg);
  data.languages = data.languages.filter((l) => !['Jupyter Notebook', 'HTML', 'CSS'].includes(l.name)); // ponytail: su tamaño infla el total
  const projects = cfg.projects || [];
  const links = cfg.links || [];
  const out = path.join(HERE, 'cards');
  await mkdir(out, { recursive: true });
  const labels = {};
  for (const theme of [THEMES.dark, THEMES.light]) {
    const specs = [
      await headerCard(theme, cfg), await aboutCard(theme, cfg), await stackCard(theme, cfg),
      await statsCard(theme, cfg, data), await languagesCard(theme, cfg, data), await streakCard(theme, cfg, data),
      await headingCard(theme),
      ...(await Promise.all(projects.map((p, i) => projectCard(theme, p, i)))),
      ...(await Promise.all(links.map((l) => linkCard(theme, l)))),
      await footerCard(theme, cfg),
    ];
    for (const spec of specs) {
      const svg = await card(spec);
      const file = `${spec.name}-${theme.name}`;
      const meta = await sharp(Buffer.from(svg)).metadata();
      if (meta.width !== spec.w || meta.height !== spec.h) throw new Error(`${file}: tamaño ${meta.width}x${meta.height}, esperado ${spec.w}x${spec.h}`);
      await writeFile(path.join(out, `${file}.svg`), svg);
      if (process.env.PREVIEW_PNG) {
        await mkdir(process.env.PREVIEW_PNG, { recursive: true });
        await sharp(Buffer.from(svg)).png().toFile(path.join(process.env.PREVIEW_PNG, `${file}.png`));
      }
      labels[spec.name] = spec.label;
    }
  }
  const p = (name, width, href) => picture(name, labels[name], width, href);
  const blocks = [
    p('header', '100%'), p('about', '100%'), p('stack', '100%'),
    `${p('stats', '49%')} ${p('languages', '49%')}`, p('streak', '100%'), p('projects', '100%'),
    projects.map((x, i) => p(`project-${i + 1}`, '49%', x.url)).join(' '),
    links.map((l) => p(`link-${l.key}`, `${Math.floor(95 / links.length)}%`, l.url)).join(' '),
    p('footer', '100%'),
  ];
  const readme = blocks.map((b) => `<p align="center">\n${b}\n</p>`).join('\n') + '\n';
  await writeFile(path.join(ROOT, 'README.md'), readme);
  await writeFile(path.join(ROOT, 'preview.html'), `<!doctype html><meta charset="utf-8"><title>Vista previa del perfil</title><style>body{background:#0d1117;max-width:1012px;margin:24px auto;padding:0 16px}@media(prefers-color-scheme:light){body{background:#fff}}p{margin:0 0 8px}img{max-width:100%}</style>\n${readme}`);
  console.log(`${Object.keys(labels).length * 2} SVG generados${data.sample ? ' (datos de muestra)' : ''}`);
}

main().catch((err) => { console.error(err); process.exit(1); });

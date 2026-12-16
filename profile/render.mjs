// Draws every card in light and dark into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const config = JSON.parse(await readFile(here('config.json'), 'utf8'));

// ---------------------------------------------------------------- themes

const THEMES = {
  light: {
    card: '#FBF3EC', border: '#EAD3CC', text: '#1E0B0C', muted: '#7A5E5A', accentText: '#C91016',
    levels: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
    // Photo tones from black to white: dark pixels are the strong squares on the light card.
    face: ['#3D0407', '#7A090E', '#B51016', '#E1141A', '#F0706A', '#F7B5AD', '#F8D6CE'],
    languages: ['#E1141A', '#1E0B0C', '#F08A80', '#7A5E5A', '#9A0B10', '#E3B9B1'],
    tile: '#F6E8E1', iconContrast: 1.9, highlight: '#1E0B0C', sweep: '#FFFFFF',
  },
  dark: {
    card: '#140A0B', border: '#2E1A1C', text: '#FBF3EC', muted: '#A98F8B', accentText: '#FF5A5E',
    levels: ['#24100F', '#5A0D12', '#9A1218', '#E1141A', '#FF5A5E'],
    // Photo tones from black to white: bright pixels are the strong squares on the dark card.
    face: ['#3A0A0D', '#5E0D12', '#8E1116', '#C2141A', '#EE2C30', '#FF7A78', '#FFD2CC'],
    languages: ['#E1141A', '#FBF3EC', '#FF8F8A', '#A98F8B', '#9A1218', '#5A2A2C'],
    tile: '#1F1011', iconContrast: 4.5, highlight: '#FBF3EC', sweep: '#FFD9D6',
  },
};

// GitHub's own language colours, for the dots on project cards.
const LANGUAGE_COLOURS = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', HTML: '#e34c26', CSS: '#663399', SCSS: '#c6538c',
  Vue: '#41b883', Go: '#00ADD8', Java: '#b07219', PHP: '#4F5D95', Shell: '#89e051', 'C++': '#f34b7d', C: '#555555',
};

// ---------------------------------------------------------------- helpers

const r = (n) => +n.toFixed(2);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const sha = (s) => createHash('sha1').update(s).digest();

function random(seed) {
  let a = sha(seed).readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FONT_FILES = Object.fromEntries(
  await Promise.all(
    [400, 700].map(async (w) => [
      w,
      await readFile(here(`node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-${w}-normal.woff2`)),
    ]),
  ),
);
const CHAR = 0.6; // JetBrains Mono: every glyph is 0.6em wide

class Card {
  constructor(w, h, theme, label, seconds = 13) {
    Object.assign(this, { w, h, t: theme, label, seconds, body: [], defs: [], css: new Set(), chars: { 400: '', 700: '' } });
  }

  add(markup) {
    this.body.push(markup);
    return this;
  }

  text(x, y, value, { size = 20, weight = 400, fill = this.t.text, anchor, cls, delay } = {}) {
    this.chars[weight] += value;
    const attrs = [
      `x="${r(x)}" y="${r(y)}" font-size="${size}" fill="${fill}"`,
      weight !== 400 && `font-weight="${weight}"`,
      anchor && `text-anchor="${anchor}"`,
      cls && `class="${cls}"`,
      delay !== undefined && `style="animation-delay:${r(delay)}s"`,
    ];
    return this.add(`<text ${attrs.filter(Boolean).join(' ')}>${esc(value)}</text>`);
  }

  // Squares that share a colour and a delay become one path. Each square is a small filled core
  // with a round-joined stroke, so growing stroke-width makes every square pop from its own centre.
  squares(list, size, { cls = 'pop' } = {}) {
    const groups = new Map();
    for (const s of list) {
      const key = `${s.fill}|${s.delay === undefined ? '' : r(s.delay)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(s);
    }
    const core = r(size / 2);
    const inset = size / 4;
    for (const [key, items] of groups) {
      const [fill, delay] = key.split('|');
      const d = items.map((s) => `M${r(s.x + inset)} ${r(s.y + inset)}h${core}v${core}h-${core}z`).join('');
      const anim = delay === '' ? '' : ` class="${cls}" style="--s:${core}px;animation-delay:${delay}s"`;
      this.add(`<path d="${d}" fill="${fill}" stroke="${fill}" stroke-width="${core}" stroke-linejoin="round"${anim}/>`);
    }
    return this;
  }

  heading(title, command, { x = 32, y = 48 } = {}) {
    this.squares([{ x, y: y - 14, fill: this.t.levels[3] }], 14);
    this.text(x + 26, y, title, { size: 24, weight: 700 });
    return this.text(x + 26 + title.length * 24 * CHAR + 18, y, command, { size: 19, fill: this.t.muted });
  }

  sampleLabel() {
    return this.text(this.w - 32, 47, 'Sample data', { size: 17, fill: this.t.muted, anchor: 'end' });
  }

  async render() {
    const faces = await Promise.all(
      Object.entries(this.chars)
        .filter(([, chars]) => chars)
        .map(async ([weight, chars]) => {
          const unique = [...new Set(chars)].sort().join('');
          const font = await subsetFont(FONT_FILES[weight], unique, { targetFormat: 'woff2' });
          return `@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format("woff2")}`;
        }),
    );
    const s = this.seconds;
    const style = `${faces.join('')}
text{font-family:JBM,ui-monospace,monospace;font-variant-ligatures:none;white-space:pre}
.pop{animation:pop ${s}s ease-out infinite both}
.fade{animation:fade ${s}s ease-out infinite both}
.flip{animation:flip ${s}s ease-out infinite both;transform-box:fill-box;transform-origin:center}
.drop{animation:drop ${s}s ease-in infinite both}
.draw{animation:draw ${s}s linear infinite both;transform-box:fill-box;transform-origin:top}
.noise{opacity:0;animation:noise ${s}s ease-in-out infinite both}
.sweep{opacity:0;animation:sweep ${s}s ease-in-out infinite both}
@keyframes pop{0%{opacity:0;stroke-width:0}1%{opacity:1}2.5%{stroke-width:calc(var(--s)*1.35)}4%,91%{opacity:1;stroke-width:var(--s)}94%,100%{opacity:0;stroke-width:0}}
@keyframes fade{0%{opacity:0}3%,91%{opacity:1}94%,100%{opacity:0}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}1%{opacity:1}4%,91%{opacity:1;transform:scaleX(1)}94%,100%{opacity:0;transform:scaleX(0)}}
@keyframes drop{0%{opacity:0;transform:translateY(-70px)}1%{opacity:1}3%{transform:translateY(0)}4%{transform:translateY(-5px)}5%,91%{opacity:1;transform:translateY(0)}94%,100%{opacity:0;transform:translateY(0)}}
@keyframes draw{0%{transform:scaleY(0)}3%,91%{transform:scaleY(1);opacity:1}94%{transform:scaleY(1);opacity:0}100%{transform:scaleY(0);opacity:0}}
@keyframes noise{0%{opacity:1}4%,94%{opacity:0}100%{opacity:1}}
@keyframes sweep{0%,32%{opacity:0;transform:translateX(0)}35%{opacity:.75}52%{opacity:.75}55%,100%{opacity:0;transform:translateX(var(--d))}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${this.w}" height="${this.h}" viewBox="0 0 ${this.w} ${this.h}" role="img" aria-label="${esc(this.label)}">
<title>${esc(this.label)}</title>
<style>${style}</style>
${this.defs.length ? `<defs>${this.defs.join('')}</defs>\n` : ''}<rect x="1" y="1" width="${this.w - 2}" height="${this.h - 2}" rx="14" fill="${this.t.card}" stroke="${this.t.border}" stroke-width="2"/>
${this.body.join('\n')}
</svg>
`;
  }
}

// ---------------------------------------------------------------- icons

// Simple 24x24 line icons, for logos simple-icons doesn't have.
const LINE_ICONS = {
  email: 'M3 5h18v14H3zM3 6l9 7 9-7',
  linkedin: 'M3 3h18v18H3zM7.5 11v6M7.5 7.5v.01M11.5 17v-6M11.5 13.5a2.5 2.5 0 0 1 5 0V17',
  fallback: 'M4 4h16v16H4zM9 9l-3 3 3 3M15 9l3 3-3 3',
};

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const luminance = (hex) => {
  const [a, b, c] = rgb(hex).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * a + 0.7152 * b + 0.0722 * c;
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const mix = (a, b, k) => {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * k).toString(16).padStart(2, '0')).join('')}`;
};

// Keep the brand colour, but move it towards the text colour until it's visible on the tile.
function visible(hex, theme, min) {
  for (let k = 0; k < 1; k += 0.1) {
    const colour = mix(hex, theme.text, k);
    if (contrast(colour, theme.tile) >= min) return colour;
  }
  return theme.text;
}

function icon(slug, x, y, size, theme) {
  const logo = simpleIcons[`si${slug[0].toUpperCase()}${slug.slice(1)}`];
  const at = `transform="translate(${r(x)} ${r(y)}) scale(${r(size / 24)})"`;
  if (logo) return `<path ${at} fill="${visible(`#${logo.hex}`, theme, theme.iconContrast)}" d="${logo.path}"/>`;
  const path = LINE_ICONS[slug] ?? LINE_ICONS.fallback;
  return `<path ${at} fill="none" stroke="${theme.accentText}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" d="${path}"/>`;
}

// ---------------------------------------------------------------- photo

const PHOTO = 360;
const GRID = 60;
const FINE = 6; // work at 6x the grid, then average
const SHADES = 18;

// The photo as a GRID x GRID list of cells with a tone from 0 (black) to 1 (white).
// config.avatar.crop {x, y, size} and config.avatar.outline [[x, y], ...] are measured in photo widths.
// Cells outside the outline are background; without an outline the whole square is drawn.
async function readPhoto({ file, crop, outline }) {
  let input;
  try {
    input = await readFile(here(file));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    console.warn(`profile/${file} is missing: the header is drawn without a photo.`);
    return null;
  }
  const { data: upright, info } = await sharp(input).rotate().flatten({ background: '#ffffff' }).toBuffer({ resolveWithObject: true });
  const W = info.width;
  const size = Math.round(Math.min((crop?.size ?? 1) * W, W, info.height));
  const left = Math.round(clamp((crop?.x ?? 0) * W, 0, W - size));
  const top = Math.round(clamp((crop?.y ?? 0) * W, 0, info.height - size));
  const n = GRID * FINE;
  const square = await sharp(upright).extract({ left, top, width: size, height: size }).resize(n, n).greyscale().png().toBuffer();
  // A wide unsharp mask lifts the eyes, nose and lips so they survive the small grid.
  const grey = await sharp(square).sharpen({ sigma: 5, m1: 0.6, m2: 0.6, x1: 0, y2: 60, y3: 60 }).extractChannel(0).raw().toBuffer();

  const corners = [[left, top], [left + size, top], [left + size, top + size], [left, top + size]].map((p) => p.map((v) => v / W));
  const points = (outline ?? corners).map(([x, y]) => `${r(((x * W - left) / size) * n)},${r(((y * W - top) / size) * n)}`).join(' ');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}"><rect width="100%" height="100%"/><polygon points="${points}" fill="#fff"/></svg>`;
  const mask = await sharp(Buffer.from(svg)).removeAlpha().extractChannel(0).raw().toBuffer();

  const cells = [];
  for (let gy = 0; gy < GRID; gy++) {
    for (let gx = 0; gx < GRID; gx++) {
      let sum = 0;
      let count = 0;
      for (let y = gy * FINE; y < (gy + 1) * FINE; y++) {
        for (let x = gx * FINE; x < (gx + 1) * FINE; x++) {
          if (mask[y * n + x] < 128) continue;
          sum += grey[y * n + x];
          count++;
        }
      }
      if (count >= (FINE * FINE) / 2) cells.push({ gx, gy, v: sum / count });
    }
  }
  const sorted = cells.map((c) => c.v).sort((a, b) => a - b);
  const lo = sorted[Math.floor(sorted.length * 0.01)];
  const hi = sorted[Math.floor(sorted.length * 0.99)];
  for (const c of cells) c.tone = Math.round(clamp((c.v - lo) / (hi - lo || 1), 0, 1) ** 0.85 * (SHADES - 1)) / (SHADES - 1);
  return cells;
}

// ---------------------------------------------------------------- pixel font

const GLYPHS = {
  A: '01110 10001 10001 11111 10001 10001 10001', B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01111 10000 10000 10000 10000 10000 01111', D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111', F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01111 10000 10000 10011 10001 10001 01111', H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111', J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001', L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001', N: '10001 11001 10101 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110', P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101', R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110', T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110', V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001', X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100', Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110', 1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111', 3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010', 5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 11110 10001 10001 10001 01110', 7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110', 9: '01110 10001 10001 01111 00001 00001 01110',
  ' ': '00000 00000 00000 00000 00000 00000 00000', '-': '00000 00000 00000 11111 00000 00000 00000',
};

// ---------------------------------------------------------------- cards

const photo = await readPhoto(config.avatar);

function header(t) {
  const c = new Card(1280, 420, t, `${config.name} (${config.title}). ${config.role.join('. ')}. ${config.location}`, 14);
  const rand = random(config.username);

  const pitch = PHOTO / GRID;
  const face = new Map(photo?.map((p) => [p.gy * GRID + p.gx, p.tone]));
  const shade = (tone) => {
    const at = tone * (t.face.length - 1);
    const i = Math.min(Math.floor(at), t.face.length - 2);
    return mix(t.face[i], t.face[i + 1], at - i);
  };
  const empty = [];
  const portrait = [];
  for (let i = 0; i < GRID * GRID; i++) {
    const [gx, gy] = [i % GRID, Math.floor(i / GRID)];
    const at = { x: 32 + gx * pitch, y: 30 + gy * pitch };
    if (face.has(i)) portrait.push({ ...at, fill: shade(face.get(i)), delay: Math.floor((gx + gy) / 4) * 0.08 });
    else empty.push({ ...at, fill: t.levels[0] });
  }
  c.squares(empty, pitch * 0.86).squares(portrait, pitch * 0.9);

  const letters = [...config.title.toUpperCase()].map((ch) => (GLYPHS[ch] ?? GLYPHS[' ']).split(' '));
  const cols = letters.length * 6 - 1 + 4;
  const rows = 13;
  const step = Math.min(20, 818 / cols);
  const cell = step * 0.84;
  const x0 = 430;
  const y0 = 34;
  const grid = [];
  const noise = [];
  const name = [];
  for (let gx = 0; gx < cols; gx++) {
    const delay = 0.5 + (gx / cols) * 2.4;
    for (let gy = 0; gy < rows; gy++) {
      const at = { x: x0 + gx * step, y: y0 + gy * step };
      grid.push({ ...at, fill: t.levels[0] });
      const level = Math.floor(rand() ** 1.6 * 5);
      if (level) noise.push({ ...at, fill: t.levels[level], delay });
      const lit = letters[Math.floor((gx - 2) / 6)]?.[gy - 3]?.[(gx - 2) % 6] === '1';
      if (gx >= 2 && lit) name.push({ ...at, fill: t.levels[3], delay });
    }
  }
  c.squares(grid, cell).squares(noise, cell, { cls: 'noise' }).squares(name, cell);

  const clip = name.map((s) => `M${r(s.x)} ${r(s.y)}h${r(cell)}v${r(cell)}h-${r(cell)}z`).join('');
  c.defs.push(
    `<clipPath id="name"><path d="${clip}"/></clipPath>`,
    `<linearGradient id="light"><stop stop-color="${t.sweep}" stop-opacity="0"/><stop offset=".5" stop-color="${t.sweep}"/><stop offset="1" stop-color="${t.sweep}" stop-opacity="0"/></linearGradient>`,
  );
  c.add(`<g clip-path="url(#name)"><rect class="sweep" style="--d:1020px" x="${x0 - 200}" y="${y0}" width="200" height="${r(rows * step)}" fill="url(#light)"/></g>`);

  let y = y0 + rows * step + 56;
  config.role.forEach((line, i) => {
    c.text(x0, y, line, i === 0 ? { size: 30, weight: 700 } : { size: 23 });
    y += 38;
  });
  c.squares([{ x: x0, y: y - 9, fill: t.levels[3] }], 13);
  return c.text(x0 + 24, y + 3, config.location, { size: 20, fill: t.muted });
}

function about(t) {
  const rowH = 50;
  const c = new Card(1280, 92 + config.about.length * rowH, t, `About: ${config.about.map((a) => `${a.message} (${a.date})`).join('; ')}`, 12);
  c.heading('about', 'git log --graph');
  config.about.forEach((entry, i) => {
    const y = 100 + i * rowH;
    const delay = 0.3 + i * 0.55;
    if (i < config.about.length - 1) {
      c.add(`<rect class="draw" style="animation-delay:${r(delay + 0.2)}s" x="43" y="${y + 3}" width="4" height="${rowH - 6}" fill="${t.levels[3]}"/>`);
    }
    c.squares([{ x: 36, y: y - 9, fill: t.levels[3], delay }], 18);
    if (i === 0) c.squares([{ x: 41, y: y - 4, fill: t.card, delay: delay + 0.1 }], 8);
    const opts = { size: 21, cls: 'fade', delay: delay + 0.1 };
    const hash = sha(entry.message).toString('hex').slice(0, 7);
    let x = 78;
    const put = (value, extra) => {
      c.text(x, y + 7, value, { ...opts, ...extra });
      x += (value.length + 1) * 21 * CHAR;
    };
    put(hash, { fill: t.muted });
    if (i === 0) put('(HEAD -> main)', { fill: t.accentText, weight: 700 });
    put(entry.message, { weight: 700 });
    c.text(1248, y + 7, entry.date, { ...opts, size: 19, fill: t.muted, anchor: 'end' });
  });
  return c;
}

function stack(t) {
  const gap = 12;
  const w = (1216 - gap * 7) / 8;
  const h = 126;
  const rows = Math.ceil(config.stack.length / 8);
  const c = new Card(1280, 74 + rows * (h + gap) + 20, t, `Stack: ${config.stack.map((s) => s.name).join(', ')}`, 12);
  c.heading('stack', `ls ~/stack | wc -l  ${config.stack.length}`);
  config.stack.forEach((tool, i) => {
    const x = 32 + (i % 8) * (w + gap);
    const y = 74 + Math.floor(i / 8) * (h + gap);
    c.add(`<g class="flip" style="animation-delay:${r(0.2 + i * 0.13)}s"><rect x="${r(x)}" y="${y}" width="${r(w)}" height="${h}" rx="10" fill="${t.tile}" stroke="${t.border}"/>`);
    c.add(icon(tool.icon, x + w / 2 - 22, y + 22, 44, t));
    c.text(x + w / 2, y + 101, tool.name, { size: Math.min(18, (w - 12) / (tool.name.length * CHAR)), weight: 700, anchor: 'middle' });
    c.add('</g>');
  });
  return c;
}

function stats(t, data) {
  const items = [['commits', data.stats.commits], ['PRs', data.stats.prs], ['issues', data.stats.issues], ['stars', data.stats.stars], ['repos', data.stats.repos]];
  const c = new Card(630, 400, t, `${data.sample ? 'Sample data. ' : ''}Stats: ${items.map(([k, v]) => `${v} ${k}`).join(', ')}`);
  c.heading('stats', 'log scale');
  if (data.sample) c.sampleLabel();
  const step = 23;
  const base = 340;
  items.forEach(([label, value], i) => {
    const mid = 32 + 566 * ((i + 0.5) / 5);
    const left = mid - step * 1.5 + 1.5;
    const row = (n, fill, delay) => [0, 1, 2].map((k) => ({ x: left + k * step, y: base - (n + 1) * step, fill, delay }));
    // 1 -> 1 block, 10 -> 4, 100 -> 7, 1000 and more -> 10
    const blocks = value > 0 ? clamp(1 + Math.round(Math.log10(value) * 3), 1, 10) : 0;
    c.squares(row(0, t.levels[0]), 20);
    for (let n = 0; n < blocks; n++) {
      const delay = 0.2 + i * 0.18 + n * 0.16;
      c.add(`<g class="drop" style="animation-delay:${r(delay)}s">`);
      c.squares(row(n, t.levels[clamp(1 + Math.floor((n / 10) * 4), 1, 4)]), 20).add('</g>');
    }
    c.text(mid, base - Math.max(blocks, 1) * step - 12, value.toLocaleString('en-US'), {
      size: 24, weight: 700, anchor: 'middle', cls: 'fade', delay: 0.3 + i * 0.18 + blocks * 0.16,
    });
    c.text(mid, base + 28, label, { size: 18, fill: t.muted, anchor: 'middle' });
  });
  return c;
}

// Whole percentages that always add up to 100 (largest remainder).
function percentages(languages) {
  const total = Object.values(languages).reduce((a, b) => a + b, 0);
  if (!total) return [];
  const sorted = Object.entries(languages).sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5);
  const rest = sorted.slice(5).reduce((a, [, size]) => a + size, 0);
  if (rest) top.push(['Other', rest]);
  const list = top.map(([name, size]) => ({ name, exact: (size / total) * 100, pct: Math.floor((size / total) * 100) }));
  let left = 100 - list.reduce((a, l) => a + l.pct, 0);
  for (const l of [...list].sort((a, b) => b.exact - b.pct - (a.exact - a.pct))) if (left-- > 0) l.pct++;
  return list;
}

function languages(t, data) {
  const list = percentages(data.languages);
  const shown = (l) => (l.pct ? `${l.pct}%` : '<1%');
  const c = new Card(630, 400, t, `${data.sample ? 'Sample data. ' : ''}Languages: ${list.map((l) => `${l.name} ${shown(l)}`).join(', ') || 'none yet'}`);
  c.heading('languages', '1 square = 1%');
  if (data.sample) c.sampleLabel();
  const colours = list.flatMap((l, i) => Array(l.pct).fill(t.languages[i]));
  const step = 28.5;
  const at = (i) => ({ x: 32 + (i % 10) * step, y: 84 + Math.floor(i / 10) * step });
  c.squares(Array.from({ length: 100 }, (_, i) => ({ ...at(i), fill: t.levels[0] })), 25);
  c.squares(colours.map((fill, i) => ({ ...at(i), fill, delay: 0.2 + i * 0.026 })), 25);
  let seen = 0;
  list.forEach((l, i) => {
    const y = 112 + i * 46;
    const delay = 0.2 + seen * 0.026;
    seen += l.pct;
    c.squares([{ x: 352, y: y - 16, fill: t.languages[i], delay }], 18);
    c.text(382, y, l.name, { size: 20, weight: 700, cls: 'fade', delay });
    c.text(598, y, shown(l), { size: 20, fill: t.muted, anchor: 'end', cls: 'fade', delay });
  });
  return c;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => `${+iso.slice(8)} ${MONTHS[+iso.slice(5, 7) - 1]}`;
const range = (from, to) => (from === to ? day(from) : `${day(from)} - ${day(to)}`);
const plural = (n) => `${n.toLocaleString('en-US')} ${n === 1 ? 'day' : 'days'}`;

function streaks(days) {
  let longest = { length: 0 };
  let run = { length: 0 };
  days.forEach((d, i) => {
    run = d.count ? { start: run.length ? run.start : i, end: i, length: run.length + 1 } : { length: 0 };
    if (run.length > longest.length) longest = run;
  });
  // A quiet today doesn't end the streak: the day isn't over yet.
  let end = days.length - 1;
  if (!days[end]?.count) end--;
  let start = end;
  while (days[start]?.count) start--;
  return { longest, current: { start: start + 1, end, length: end - start } };
}

function streak(t, data) {
  const { days, total } = data.calendar;
  const { longest, current } = streaks(days);
  const dates = (s) => (s.length ? range(days[s.start].date, days[s.end].date) : 'no days yet');
  const c = new Card(1280, 300, t, `${data.sample ? 'Sample data. ' : ''}${total} contributions in the past year. Current streak ${plural(current.length)}. Longest streak ${plural(longest.length)}.`, 14);
  c.heading('streak', 'git log --since="1 year ago"');
  if (data.sample) c.sampleLabel();

  const step = 17.2;
  const offset = new Date(`${days[0].date}T00:00:00Z`).getUTCDay();
  const at = (i) => ({ week: Math.floor((i + offset) / 7), x: 32 + Math.floor((i + offset) / 7) * step, y: 116 + ((i + offset) % 7) * step });
  c.squares(days.map((d, i) => ({ ...at(i), fill: t.levels[0] })), 14.4);
  c.squares(days.flatMap((d, i) => (d.level ? [{ ...at(i), fill: t.levels[d.level], delay: 0.1 + at(i).week * 0.025 }] : [])), 14.4);
  if (longest.length) {
    const each = Math.min(0.14, 2 / longest.length);
    c.squares(Array.from({ length: longest.length }, (_, k) => ({ ...at(longest.start + k), fill: t.highlight, delay: 1.7 + k * each })), 14.4);
  }
  let lastLabel = -9;
  days.forEach((d, i) => {
    const { week, x } = at(i);
    if (d.date.endsWith('-01') && week - lastLabel > 2 && week < 51) {
      c.text(x, 104, MONTHS[+d.date.slice(5, 7) - 1], { size: 16, fill: t.muted });
      lastLabel = week;
    }
  });
  c.squares([{ x: 32, y: 256, fill: t.highlight }], 14.4);
  c.text(56, 269, 'longest streak', { size: 17, fill: t.muted });

  [
    ['contributions', total.toLocaleString('en-US'), range(days[0].date, days.at(-1).date)],
    ['current streak', plural(current.length), dates(current)],
    ['longest streak', plural(longest.length), dates(longest)],
  ].forEach(([label, value, when], i) => {
    const y = 106 + i * 66;
    c.text(980, y, value, { size: 27, weight: 700, fill: i === 2 ? t.accentText : t.text });
    c.text(980, y + 23, `${label} `, { size: 16, fill: t.muted });
    c.text(1248, y, when, { size: 16, fill: t.muted, anchor: 'end' });
  });
  return c;
}

function projectsHeading(t) {
  const c = new Card(1280, 80, t, 'Projects', 12);
  c.heading('projects', 'ls ~/projects');
  const rand = random('projects');
  const list = [];
  for (let x = 0; x < 36; x++) {
    for (let y = 0; y < 2; y++) list.push({ x: 1248 - (36 - x) * 18 + 3, y: 24 + y * 18, fill: t.levels[Math.floor(rand() * 5)], delay: 0.2 + x * 0.05 });
  }
  return c.squares(list, 15);
}

function wrap(value, width) {
  const lines = [''];
  for (const word of value.split(' ')) {
    const line = lines.at(-1);
    if (line && line.length + word.length + 1 > width) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

function project(t, p) {
  const c = new Card(630, 216, t, `${p.name}: ${p.description}. ${p.language}. ${p.tags.join(', ')}`, 12);
  c.squares([{ x: 30, y: 33, fill: t.levels[3] }], 16);
  c.text(58, 49, p.name, { size: 25, weight: 700 });

  // A small mirrored 5x5 emblem made from the project's name.
  const bits = sha(p.name);
  const emblem = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 5; x++) {
      const on = bits[y * 3 + (x > 2 ? 4 - x : x)] & 1;
      emblem.push({ x: 518 + x * 16, y: 26 + y * 16, fill: t.levels[on ? 3 : 0], delay: 0.2 + (x + y) * 0.14 });
    }
  }
  c.squares(emblem, 13.4);

  wrap(p.description, 40).slice(0, 3).forEach((line, i) => c.text(30, 88 + i * 27, line, { size: 19, fill: t.muted }));
  c.add(`<circle cx="38" cy="180" r="8" fill="${LANGUAGE_COLOURS[p.language] ?? t.muted}"/>`);
  c.text(54, 186, p.language, { size: 18 });
  let x = 600;
  [...p.tags].reverse().forEach((tag, i) => {
    const w = tag.length * 16 * CHAR + 22;
    x -= w;
    c.add(`<g class="fade" style="animation-delay:${r(0.7 + (p.tags.length - i) * 0.15)}s"><rect x="${r(x)}" y="164" width="${r(w)}" height="32" rx="6" fill="${t.levels[0]}"/>`);
    c.text(x + w / 2, 185.5, tag, { size: 16, fill: t.accentText, anchor: 'middle' }).add('</g>');
    x -= 8;
  });
  return c;
}

function link(t, l) {
  const c = new Card(294, 84, t, l.name, 12);
  c.add(icon(l.icon, 24, 26, 32, t));
  c.text(72, 50, l.name, { size: 23, weight: 700 });
  return c.squares([0, 1, 2].map((i) => ({ x: 252, y: 20 + i * 16, fill: t.levels[i + 1], delay: 0.3 + i * 0.25 })), 13);
}

function footer(t) {
  const c = new Card(1280, 160, t, 'git push origin main. Everything up-to-date', 12);
  c.text(32, 50, '$', { size: 22, weight: 700, fill: t.accentText });
  [...'git push origin main'].forEach((ch, i) => {
    if (ch !== ' ') c.text(58 + i * 22 * CHAR, 50, ch, { size: 22, weight: 700, cls: 'fade', delay: 0.1 + i * 0.05 });
  });
  const n = 64;
  const bar = Array.from({ length: n }, (_, i) => ({ x: 32 + i * 19.05, y: 72, i }));
  c.squares(bar.map((b) => ({ ...b, fill: t.levels[0] })), 16);
  c.squares(bar.map((b) => ({ ...b, fill: t.levels[1 + Math.floor((b.i / n) * 3)], delay: 1.2 + b.i * 0.025 })), 16);
  return c.text(32, 130, 'Everything up-to-date', { size: 20, fill: t.muted, cls: 'fade', delay: 2.9 });
}

// ---------------------------------------------------------------- data

function sampleData() {
  const rand = random('sample');
  const days = [];
  const end = Date.UTC(2026, 11, 16);
  for (let i = 367; i >= 0; i--) {
    const busy = (i > 150 && i < 172) || i < 6;
    const count = busy || rand() > 0.55 ? 1 + Math.floor(rand() ** 2 * 11) : 0;
    days.push({ date: new Date(end - i * 864e5).toISOString().slice(0, 10), count, level: count ? clamp(Math.ceil(count / 3), 1, 4) : 0 });
  }
  return {
    sample: true,
    stats: { commits: 420, prs: 18, issues: 7, stars: 12, repos: 24, followers: 10 },
    languages: { Python: 38, JavaScript: 24, HTML: 14, SCSS: 12, CSS: 8, Other: 4 },
    calendar: { total: days.reduce((a, d) => a + d.count, 0), days },
  };
}

async function loadData() {
  try {
    return JSON.parse(await readFile(here('data/github.json'), 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    console.log('No fetched data: using sample data, labelled on the cards.');
    return sampleData();
  }
}

// ---------------------------------------------------------------- output

const data = await loadData();
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const projectCards = config.projects.map((p) => [`project-${slug(p.name)}`, (t) => project(t, p), p.link]);
// A link without a url is left out until config.json has one.
const linkCards = config.links.filter((l) => l.url).map((l) => [`link-${slug(l.name)}`, (t) => link(t, l), l.url]);
const cards = [
  ['header', header], ['about', about], ['stack', stack],
  ['stats', (t) => stats(t, data)], ['languages', (t) => languages(t, data)], ['streak', (t) => streak(t, data)],
  ['projects', projectsHeading], ...projectCards, ...linkCards, ['footer', footer],
];

await mkdir(here('cards/'), { recursive: true });
const written = new Set();
const labels = {};
for (const [name, draw] of cards) {
  for (const theme of ['light', 'dark']) {
    const card = draw(THEMES[theme]);
    labels[name] = card.label;
    const file = `${name}-${theme}.svg`;
    if (written.has(file)) throw new Error(`Two cards are both called ${file}: rename one in config.json`);
    await writeFile(here(`cards/${file}`), await card.render());
    written.add(file);
  }
}
for (const file of await readdir(here('cards/'))) {
  if (file.endsWith('.svg') && !written.has(file)) await rm(here(`cards/${file}`));
}

function picture(name, width, href) {
  const img = `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(labels[name])}"></picture>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}
const rows = [
  [picture('header', '100%')], [picture('about', '100%')], [picture('stack', '100%')],
  [picture('stats', '49%'), picture('languages', '49%')],
  [picture('streak', '100%')], [picture('projects', '100%')],
];
for (let i = 0; i < projectCards.length; i += 2) rows.push(projectCards.slice(i, i + 2).map(([name, , href]) => picture(name, '49%', href)));
const linkWidth = `${Math.floor(96 / Math.max(linkCards.length, 4)) - (linkCards.length > 4 ? 0 : 1)}%`; // 4 buttons: 23%, 5: 19%
rows.push(linkCards.map(([name, , href]) => picture(name, linkWidth, href)), [picture('footer', '100%')]);

const readme = `<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->\n\n${rows.map((row) => `<p align="center">\n  ${row.join('\n  ')}\n</p>`).join('\n\n')}\n`;
await writeFile(here('../README.md'), readme);
console.log(`Wrote ${written.size} cards to ${fileURLToPath(here('cards/'))} and README.md`);

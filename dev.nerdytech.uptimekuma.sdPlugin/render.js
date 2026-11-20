'use strict';
/*
 * Key renderer: draws a 144x144 status card (gradient, icon, pixel-font text, heartbeat strip)
 * with no dependencies. Everything is drawn into a 2x supersampled RGB buffer and averaged down,
 * then encoded as a PNG data URI for the Stream Deck "setImage" event.
 */

const zlib = require('zlib');

const SIZE = 144;
const SS = 2;
const W = SIZE * SS;
const HIST_LEN = 16;

// ------------------------------------------------------------------ PNG encoder
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePNG(rgb, w, h) {
  const stride = 1 + w * 3;
  const raw = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) rgb.copy(raw, y * stride + 1, y * w * 3, (y + 1) * w * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------- 5x7 font
const F = (...rows) => rows;
const FONT = {
  ' ': F('     ', '     ', '     ', '     ', '     ', '     ', '     '),
  A: F(' ### ', '#   #', '#   #', '#####', '#   #', '#   #', '#   #'),
  B: F('#### ', '#   #', '#   #', '#### ', '#   #', '#   #', '#### '),
  C: F(' ####', '#    ', '#    ', '#    ', '#    ', '#    ', ' ####'),
  D: F('#### ', '#   #', '#   #', '#   #', '#   #', '#   #', '#### '),
  E: F('#####', '#    ', '#    ', '#### ', '#    ', '#    ', '#####'),
  F: F('#####', '#    ', '#    ', '#### ', '#    ', '#    ', '#    '),
  G: F(' ####', '#    ', '#    ', '#  ##', '#   #', '#   #', ' ####'),
  H: F('#   #', '#   #', '#   #', '#####', '#   #', '#   #', '#   #'),
  I: F('#####', '  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '#####'),
  J: F('  ###', '   # ', '   # ', '   # ', '   # ', '#  # ', ' ##  '),
  K: F('#   #', '#  # ', '# #  ', '##   ', '# #  ', '#  # ', '#   #'),
  L: F('#    ', '#    ', '#    ', '#    ', '#    ', '#    ', '#####'),
  M: F('#   #', '## ##', '# # #', '# # #', '#   #', '#   #', '#   #'),
  N: F('#   #', '##  #', '# # #', '#  ##', '#   #', '#   #', '#   #'),
  O: F(' ### ', '#   #', '#   #', '#   #', '#   #', '#   #', ' ### '),
  P: F('#### ', '#   #', '#   #', '#### ', '#    ', '#    ', '#    '),
  Q: F(' ### ', '#   #', '#   #', '#   #', '# # #', '#  # ', ' ## #'),
  R: F('#### ', '#   #', '#   #', '#### ', '# #  ', '#  # ', '#   #'),
  S: F(' ####', '#    ', '#    ', ' ### ', '    #', '    #', '#### '),
  T: F('#####', '  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '  #  '),
  U: F('#   #', '#   #', '#   #', '#   #', '#   #', '#   #', ' ### '),
  V: F('#   #', '#   #', '#   #', '#   #', '#   #', ' # # ', '  #  '),
  W: F('#   #', '#   #', '#   #', '# # #', '# # #', '## ##', '#   #'),
  X: F('#   #', '#   #', ' # # ', '  #  ', ' # # ', '#   #', '#   #'),
  Y: F('#   #', '#   #', ' # # ', '  #  ', '  #  ', '  #  ', '  #  '),
  Z: F('#####', '    #', '   # ', '  #  ', ' #   ', '#    ', '#####'),
  0: F(' ### ', '#   #', '#  ##', '# # #', '##  #', '#   #', ' ### '),
  1: F('  #  ', ' ##  ', '  #  ', '  #  ', '  #  ', '  #  ', ' ### '),
  2: F(' ### ', '#   #', '    #', '   # ', '  #  ', ' #   ', '#####'),
  3: F(' ### ', '#   #', '    #', '  ## ', '    #', '#   #', ' ### '),
  4: F('   # ', '  ## ', ' # # ', '#  # ', '#####', '   # ', '   # '),
  5: F('#####', '#    ', '#### ', '    #', '    #', '#   #', ' ### '),
  6: F('  ## ', ' #   ', '#    ', '#### ', '#   #', '#   #', ' ### '),
  7: F('#####', '    #', '   # ', '  #  ', ' #   ', ' #   ', ' #   '),
  8: F(' ### ', '#   #', '#   #', ' ### ', '#   #', '#   #', ' ### '),
  9: F(' ### ', '#   #', '#   #', ' ####', '    #', '   # ', ' ##  '),
  '.': F('     ', '     ', '     ', '     ', '     ', ' ##  ', ' ##  '),
  ',': F('     ', '     ', '     ', '     ', ' ##  ', '  #  ', ' #   '),
  '-': F('     ', '     ', '     ', '#####', '     ', '     ', '     '),
  _: F('     ', '     ', '     ', '     ', '     ', '     ', '#####'),
  '/': F('    #', '    #', '   # ', '  #  ', ' #   ', '#    ', '#    '),
  '%': F('##  #', '##  #', '   # ', '  #  ', ' #   ', '#  ##', '#  ##'),
  ':': F('     ', ' ##  ', ' ##  ', '     ', ' ##  ', ' ##  ', '     '),
  '+': F('     ', '  #  ', '  #  ', '#####', '  #  ', '  #  ', '     '),
  '!': F('  #  ', '  #  ', '  #  ', '  #  ', '  #  ', '     ', '  #  '),
  '?': F(' ### ', '#   #', '    #', '   # ', '  #  ', '     ', '  #  '),
  "'": F('  #  ', '  #  ', '     ', '     ', '     ', '     ', '     '),
  '"': F(' # # ', ' # # ', '     ', '     ', '     ', '     ', '     '),
  '&': F(' ##  ', '#  # ', '#  # ', ' ##  ', '# # #', '#  # ', ' ## #'),
  '*': F('     ', '# # #', ' ### ', '#####', ' ### ', '# # #', '     '),
  '(': F('   # ', '  #  ', ' #   ', ' #   ', ' #   ', '  #  ', '   # '),
  ')': F(' #   ', '  #  ', '   # ', '   # ', '   # ', '  #  ', ' #   '),
};

function textWidth(str, s) {
  return str.length === 0 ? 0 : str.length * 6 * s - s;
}

// -------------------------------------------------------------- colour helpers
function hex(h) {
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];

// Heartbeat bar colours per status (1 up, 0 down, 2 pending, 3 maintenance, -1 unknown/paused)
const BAR_COLORS = {
  1: hex('#4ade80'),
  0: hex('#ff6b6b'),
  2: hex('#fbbf24'),
  3: hex('#60a5fa'),
  '-1': hex('#9aa0a8'),
};

// ------------------------------------------------------------------- canvas
function newCanvas() {
  return new Float32Array(W * W * 3);
}

function putPx(c, x, y, rgb, a) {
  if (x < 0 || y < 0 || x >= W || y >= W) return;
  const i = (y * W + x) * 3;
  if (a >= 1) {
    c[i] = rgb[0]; c[i + 1] = rgb[1]; c[i + 2] = rgb[2];
  } else {
    c[i] += (rgb[0] - c[i]) * a;
    c[i + 1] += (rgb[1] - c[i + 1]) * a;
    c[i + 2] += (rgb[2] - c[i + 2]) * a;
  }
}

// Paint every supersampled pixel whose centre passes inside(x, y), in design units.
function paint(c, bx0, by0, bx1, by1, inside, color, alpha) {
  const xs = Math.max(0, Math.floor(bx0 * SS)), xe = Math.min(W, Math.ceil(bx1 * SS));
  const ys = Math.max(0, Math.floor(by0 * SS)), ye = Math.min(W, Math.ceil(by1 * SS));
  const a = alpha === undefined ? 1 : alpha;
  for (let y = ys; y < ye; y++) {
    for (let x = xs; x < xe; x++) {
      const dx = (x + 0.5) / SS, dy = (y + 0.5) / SS;
      if (!inside(dx, dy)) continue;
      putPx(c, x, y, typeof color === 'function' ? color(dx, dy) : color, a);
    }
  }
}

function rrectTest(x, y, w, h, r) {
  return (px, py) => {
    if (px < x || px > x + w || py < y || py > y + h) return false;
    const cx = Math.min(Math.max(px, x + r), x + w - r);
    const cy = Math.min(Math.max(py, y + r), y + h - r);
    const dx = px - cx, dy = py - cy;
    return dx * dx + dy * dy <= r * r;
  };
}
function fillRRect(c, x, y, w, h, r, color, alpha) {
  paint(c, x, y, x + w, y + h, rrectTest(x, y, w, h, r), color, alpha);
}
function fillCircle(c, cx, cy, r, color, alpha) {
  paint(c, cx - r, cy - r, cx + r, cy + r, (px, py) => (px - cx) * (px - cx) + (py - cy) * (py - cy) <= r * r, color, alpha);
}
function capsule(c, x1, y1, x2, y2, w, color, alpha) {
  const r = w / 2;
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy || 1;
  paint(c, Math.min(x1, x2) - r, Math.min(y1, y2) - r, Math.max(x1, x2) + r, Math.max(y1, y2) + r, (px, py) => {
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const qx = x1 + t * dx - px, qy = y1 + t * dy - py;
    return qx * qx + qy * qy <= r * r;
  }, color, alpha);
}
function polyline(c, pts, w, color, alpha) {
  for (let i = 0; i + 1 < pts.length; i++) capsule(c, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, color, alpha);
}

function drawText(c, str, x, y, s, color, alpha) {
  let cx = x;
  for (const ch of String(str).toUpperCase()) {
    const glyph = FONT[ch] || FONT['?'];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === '#') paint(c, cx + col * s, y + row * s, cx + (col + 1) * s, y + (row + 1) * s, () => true, color, alpha);
      }
    }
    cx += 6 * s;
  }
}
function drawTextCentered(c, str, y, s, color) {
  const x = Math.round((SIZE - textWidth(str, s)) / 2);
  drawText(c, str, x + 1, y + 1, s, BLACK, 0.35); // soft shadow for legibility on bright colours
  drawText(c, str, x, y, s, color, 1);
}

// Pick the largest scale that fits; truncate with ".." if even the smallest does not.
function fitText(str, scales) {
  const maxW = 124;
  for (const s of scales) if (textWidth(str, s) <= maxW) return { str, s };
  const s = scales[scales.length - 1];
  const maxChars = Math.floor((maxW + s) / (6 * s));
  return { str: str.slice(0, Math.max(1, maxChars - 2)) + '..', s };
}

// -------------------------------------------------------------------- icons
const ICONS = {
  up: [{ t: 'poly', p: [[-8, 0], [-2.5, 6.5], [8.5, -6]], w: 4.6 }],
  down: [{ t: 'poly', p: [[-7, -7], [7, 7]], w: 4.6 }, { t: 'poly', p: [[-7, 7], [7, -7]], w: 4.6 }],
  pending: [{ t: 'poly', p: [[0, -9], [0, 2]], w: 4.6 }, { t: 'dot', x: 0, y: 8, r: 2.7 }],
  maint: [{ t: 'poly', p: [[-4.5, -8], [-4.5, 8]], w: 4.6 }, { t: 'poly', p: [[4.5, -8], [4.5, 8]], w: 4.6 }],
  na: [{ t: 'dot', x: -9, y: 0, r: 2.9 }, { t: 'dot', x: 0, y: 0, r: 2.9 }, { t: 'dot', x: 9, y: 0, r: 2.9 }],
  err: [
    { t: 'poly', p: [[0, -10], [10.5, 8], [-10.5, 8], [0, -10]], w: 3.2 },
    { t: 'poly', p: [[0, -3], [0, 2]], w: 3 },
    { t: 'dot', x: 0, y: 5.2, r: 1.7 },
  ],
  ping: [{ t: 'poly', p: [[-10, 0], [-4, 0], [-1, -8], [3, 8], [6, 0], [10, 0]], w: 3.4 }],
  cert: [
    { t: 'rrect', x: -8, y: -1, w: 16, h: 12, r: 3 },
    { t: 'poly', p: [[-4.5, -1], [-4.5, -5], [-2, -8.5], [2, -8.5], [4.5, -5], [4.5, -1]], w: 3 },
  ],
};

function drawIcon(c, name, cx, cy, color) {
  fillCircle(c, cx, cy, 17, BLACK, 0.18);
  fillCircle(c, cx, cy, 16, WHITE, 0.2);
  for (const e of ICONS[name] || ICONS.na) {
    if (e.t === 'poly') polyline(c, e.p.map(([x, y]) => [cx + x, cy + y]), e.w, color, 1);
    else if (e.t === 'dot') fillCircle(c, cx + e.x, cy + e.y, e.r, color, 1);
    else if (e.t === 'rrect') fillRRect(c, cx + e.x, cy + e.y, e.w, e.h, e.r, color, 1);
  }
}

// ----------------------------------------------------------------- composition
function drawHistory(c, hist) {
  const h = (hist || []).slice(-HIST_LEN);
  if (h.length === 0) return;
  fillRRect(c, 12, 113, 120, 18, 6, BLACK, 0.3);
  for (let slot = 0; slot < HIST_LEN; slot++) {
    const idx = slot - (HIST_LEN - h.length);
    const bx = 17 + slot * 7;
    if (idx >= 0) fillRRect(c, bx, 116, 5, 12, 2, BAR_COLORS[h[idx]] || BAR_COLORS['-1'], 1);
    else fillRRect(c, bx, 116, 5, 12, 2, WHITE, 0.13);
  }
}

/*
 * spec: { color: '#rrggbb', icon, name, value, caption, hist: [status...], minimal }
 * minimal = only the card and the heartbeat strip, leaving the middle free for host-drawn text.
 * Returns a Buffer of SIZE*SIZE*3 RGB bytes.
 */
function drawKey(spec) {
  const c = newCanvas();
  const base = hex(spec.color);

  // dark frame + gradient card
  paint(c, 0, 0, SIZE, SIZE, () => true, [18, 21, 26], 1);
  const top = mix(base, WHITE, 0.2), bottom = mix(base, BLACK, 0.45);
  const grad = (x, y) => mix(top, bottom, Math.min(1, Math.max(0, (y - 5) / 134)));
  fillRRect(c, 5, 5, 134, 134, 16, grad, 1);

  // accent border: ring between the outer card edge and a 2px inset
  const outer = rrectTest(5, 5, 134, 134, 16), inner = rrectTest(7, 7, 130, 130, 14);
  paint(c, 5, 5, 139, 139, (x, y) => outer(x, y) && !inner(x, y), mix(base, WHITE, 0.4), 0.6);

  if (!spec.minimal) {
    drawIcon(c, spec.icon || 'na', 72, 36, WHITE);

    const name = fitText(String(spec.name || ''), [2, 1]);
    drawTextCentered(c, name.str, name.s === 2 ? 60 : 64, name.s, mix(base, WHITE, 0.82));

    const value = fitText(String(spec.value || ''), [3, 2, 1]);
    drawTextCentered(c, value.str, Math.round(79 + (21 - 7 * value.s) / 2), value.s, WHITE);

    if (spec.caption) {
      const cap = fitText(String(spec.caption), [1]);
      drawTextCentered(c, cap.str, 104, 1, mix(base, WHITE, 0.78));
    }
  }
  drawHistory(c, spec.hist);

  // average SSxSS blocks down to SIZE x SIZE
  const out = Buffer.alloc(SIZE * SIZE * 3);
  const n = SS * SS;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const i = ((y * SS + sy) * W + x * SS + sx) * 3;
          r += c[i]; g += c[i + 1]; b += c[i + 2];
        }
      }
      const o = (y * SIZE + x) * 3;
      out[o] = Math.round(r / n); out[o + 1] = Math.round(g / n); out[o + 2] = Math.round(b / n);
    }
  }
  return out;
}

const cache = new Map();
function keyPngDataUri(spec) {
  const key = JSON.stringify([spec.color, spec.icon, spec.name, spec.value, spec.caption, spec.minimal ? 1 : 0, (spec.hist || []).slice(-HIST_LEN)]);
  if (cache.has(key)) return cache.get(key);
  if (cache.size > 300) cache.clear();
  const uri = 'data:image/png;base64,' + encodePNG(drawKey(spec), SIZE, SIZE).toString('base64');
  cache.set(key, uri);
  return uri;
}

module.exports = { SIZE, HIST_LEN, drawKey, keyPngDataUri, encodePNG, textWidth, FONT };

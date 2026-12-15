// Reads a QR code in a camera frame, for the phone page's scanner. phone.js loads this only while it
// scans, and only where the browser can't read QR codes itself (an iPhone, for one: Android's Chrome has
// BarcodeDetector). It reads versions 1 to 10 (the monitor's code is a 3 or a 4), any level of error
// correction, and numeric, alphanumeric, byte (UTF-8) and kanji data.
//
// How: the frame goes black and white against its local brightness. The three big squares are runs of
// dark, light, dark, light, dark in the proportions 1:1:3:1:1, checked down and diagonally as well; the
// one in the corner, and which way round the other two are, give the code's orientation, and their
// spacing its size. The small square near the fourth corner pins down the perspective. Each module is
// read at its middle, the format bits say which mask to take off and how much error correction there is,
// and Reed-Solomon puts right what the camera got wrong.
//
//   decodeQR(rgba, width, height)   a canvas's ImageData.data -> the text, or null
//   decodeLuma(gray, width, height) the same from one brightness byte a pixel
//   decodeMatrix(modules, size)     a grid already read (1 = dark, row by row) -> the text, or null

// ---------------------------------------------------------------- tables
// Error correction, versions 1 to 10, levels L, M, Q, H: [codewords of correction in each block,
// [blocks, data codewords in each], (a second group of blocks one data codeword longer)]
const EC_BLOCKS = [
  null,
  [[7, [1, 19]], [10, [1, 16]], [13, [1, 13]], [17, [1, 9]]],
  [[10, [1, 34]], [16, [1, 28]], [22, [1, 22]], [28, [1, 16]]],
  [[15, [1, 55]], [26, [1, 44]], [18, [2, 17]], [22, [2, 13]]],
  [[20, [1, 80]], [18, [2, 32]], [26, [2, 24]], [16, [4, 9]]],
  [[26, [1, 108]], [24, [2, 43]], [18, [2, 15], [2, 16]], [22, [2, 11], [2, 12]]],
  [[18, [2, 68]], [16, [4, 27]], [24, [4, 19]], [28, [4, 15]]],
  [[20, [2, 78]], [18, [4, 31]], [18, [2, 14], [4, 15]], [26, [4, 13], [1, 14]]],
  [[24, [2, 97]], [22, [2, 38], [2, 39]], [22, [4, 18], [2, 19]], [26, [4, 14], [2, 15]]],
  [[30, [2, 116]], [22, [3, 36], [2, 37]], [20, [4, 16], [4, 17]], [24, [4, 12], [4, 13]]],
  [[18, [2, 68], [2, 69]], [26, [4, 43], [1, 44]], [24, [6, 19], [2, 20]], [28, [6, 15], [2, 16]]],
];
const MAX_VERSION = EC_BLOCKS.length - 1;
// where the small alignment squares are centred, across and down, by version
const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
// the format bits' two level bits (M = 00, L = 01, H = 10, Q = 11) -> the column in EC_BLOCKS
const LEVEL = [1, 0, 3, 2];
// the 32 format words as they appear in a code: 5 bits, 10 of BCH check, masked with 0x5412
const FORMATS = [];
for (let d = 0; d < 32; d++) {
  let rem = d << 10;
  for (let b = 14; b >= 10; b--) if (rem & (1 << b)) rem ^= 0x537 << (b - 10);
  FORMATS.push(((d << 10) | rem) ^ 0x5412);
}
// the eight masks, by row i and column j
const MASKS = [
  (i, j) => ((i + j) & 1) === 0,
  (i) => (i & 1) === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (((i >> 1) + ((j / 3) | 0)) & 1) === 0,
  (i, j) => (i * j) % 6 === 0,
  (i, j) => (i * j) % 6 < 3,
  (i, j) => ((i + j + ((i * j) % 3)) & 1) === 0,
];
const ALNUM = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

// ---------------------------------------------------------------- GF(256), x^8 + x^4 + x^3 + x^2 + 1
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const inv = (a) => EXP[255 - LOG[a]];

// polynomials: coefficient arrays, lowest power first, no trailing zeros (zero is [0])
function trim(p) {
  let n = p.length;
  while (n > 1 && p[n - 1] === 0) n--;
  return n === p.length ? p : p.slice(0, n);
}
const deg = (p) => p.length - 1;
const isZero = (p) => p.length === 1 && p[0] === 0;
function add(a, b) {
  const [long, short] = a.length >= b.length ? [a, b] : [b, a];
  const r = long.slice();
  for (let i = 0; i < short.length; i++) r[i] ^= short[i];
  return trim(r);
}
function times(a, b) {
  if (isZero(a) || isZero(b)) return [0];
  const r = new Array(a.length + b.length - 1).fill(0);
  for (let i = 0; i < a.length; i++) if (a[i]) for (let j = 0; j < b.length; j++) r[i + j] ^= mul(a[i], b[j]);
  return trim(r);
}
// a times c x^d
function shifted(a, d, c) {
  if (!c || isZero(a)) return [0];
  const r = new Array(a.length + d).fill(0);
  for (let i = 0; i < a.length; i++) r[i + d] = mul(a[i], c);
  return trim(r);
}
function evalAt(p, x) {
  let v = 0;
  for (let i = p.length - 1; i >= 0; i--) v = mul(v, x) ^ p[i];
  return v;
}

// ---------------------------------------------------------------- Reed-Solomon
// The block's syndromes (its first codeword is the highest power), or null when they're all zero.
function syndromes(cw, n2) {
  const s = new Array(n2);
  let bad = false;
  for (let i = 0; i < n2; i++) {
    const x = EXP[i];
    let v = 0;
    for (let k = 0; k < cw.length; k++) v = mul(v, x) ^ cw[k];
    s[i] = v;
    if (v) bad = true;
  }
  return bad ? s : null;
}
// Puts the block right in place, n2 of its codewords being correction. False: too damaged to.
function correct(cw, n2) {
  const s = syndromes(cw, n2);
  if (!s) return true;
  // Euclid's algorithm on x^n2 and the syndromes gives the error locator (sigma) and evaluator (omega)
  let rLast = shifted([1], n2, 1);
  let r = trim(s);
  let tLast = [0];
  let t = [1];
  while (2 * deg(r) >= n2) {
    const rLastLast = rLast;
    const tLastLast = tLast;
    rLast = r;
    tLast = t;
    if (isZero(rLast)) return false;
    r = rLastLast;
    let q = [0];
    const lead = inv(rLast[deg(rLast)]);
    while (deg(r) >= deg(rLast) && !isZero(r)) {
      const d = deg(r) - deg(rLast);
      const c = mul(r[deg(r)], lead);
      q = add(q, shifted([1], d, c));
      r = add(r, shifted(rLast, d, c));
    }
    t = add(times(q, tLast), tLastLast);
    if (deg(r) >= deg(rLast)) return false;
  }
  if (!t[0]) return false;
  const norm = inv(t[0]);
  const sigma = shifted(t, 0, norm);
  const omega = shifted(r, 0, norm);
  // where the errors are: the roots of sigma (Chien search), then how big (Forney)
  const n = deg(sigma);
  if (2 * n > n2) return false;
  const locs = [];
  if (n === 1) locs.push(sigma[1]);
  else for (let i = 1; i < 256 && locs.length < n; i++) if (!evalAt(sigma, i)) locs.push(inv(i));
  if (locs.length !== n) return false;
  for (let i = 0; i < n; i++) {
    const xi = inv(locs[i]);
    let den = 1;
    for (let j = 0; j < n; j++) if (j !== i) den = mul(den, 1 ^ mul(locs[j], xi));
    const pos = cw.length - 1 - LOG[locs[i]];
    if (pos < 0 || !den) return false;
    cw[pos] ^= mul(evalAt(omega, xi), inv(den));
  }
  return !syndromes(cw, n2);
}

// ---------------------------------------------------------------- reading the grid
function bitCount(v) {
  let n = 0;
  for (; v; n++) v &= v - 1;
  return n;
}
// The format (level and mask, 5 bits) from either of its two copies, up to 3 bits wrong. -1: unreadable.
function readFormat(m, n) {
  const at = (x, y) => m[y * n + x];
  let a = 0;
  for (let x = 0; x < 6; x++) a = (a << 1) | at(x, 8);
  a = (a << 1) | at(7, 8);
  a = (a << 1) | at(8, 8);
  a = (a << 1) | at(8, 7);
  for (let y = 5; y >= 0; y--) a = (a << 1) | at(8, y);
  let b = 0;
  for (let y = n - 1; y >= n - 7; y--) b = (b << 1) | at(8, y);
  for (let x = n - 8; x < n; x++) b = (b << 1) | at(x, 8);
  let best = -1;
  let bestErr = 4;
  for (let d = 0; d < 32; d++) {
    const e = Math.min(bitCount(a ^ FORMATS[d]), bitCount(b ^ FORMATS[d]));
    if (e < bestErr) {
      bestErr = e;
      best = d;
    }
  }
  return best;
}

// which modules aren't data: finders and their format bits, alignment squares, timing lines, version bits
const FUNCTION_MASKS = [];
function functionMask(version) {
  if (FUNCTION_MASKS[version]) return FUNCTION_MASKS[version];
  const n = 17 + 4 * version;
  const f = new Uint8Array(n * n);
  const set = (left, top, w, h) => {
    for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) f[y * n + x] = 1;
  };
  set(0, 0, 9, 9);
  set(n - 8, 0, 8, 9);
  set(0, n - 8, 9, 8);
  const c = ALIGN[version];
  const k = c.length;
  for (let a = 0; a < k; a++) {
    for (let b = 0; b < k; b++) {
      // none where a finder is
      if ((a !== 0 || (b !== 0 && b !== k - 1)) && (a !== k - 1 || b !== 0)) set(c[b] - 2, c[a] - 2, 5, 5);
    }
  }
  set(6, 9, 1, n - 17);
  set(9, 6, n - 17, 1);
  if (version > 6) {
    set(n - 11, 0, 3, 6);
    set(0, n - 11, 6, 3);
  }
  return (FUNCTION_MASKS[version] = f);
}

// The codewords in the order they were laid: two columns at a time from the right, up then down,
// skipping the vertical timing line, with the mask taken off.
function readCodewords(m, n, version, mask, total) {
  const f = functionMask(version);
  const out = new Uint8Array(total);
  let count = 0;
  let cur = 0;
  let bits = 0;
  let up = true;
  for (let j = n - 1; j > 0; j -= 2) {
    if (j === 6) j--;
    for (let c = 0; c < n; c++) {
      const i = up ? n - 1 - c : c;
      for (let col = 0; col < 2; col++) {
        const x = j - col;
        if (f[i * n + x]) continue;
        cur = (cur << 1) | (m[i * n + x] ^ (mask(i, x) ? 1 : 0));
        if (++bits === 8) {
          if (count < total) out[count] = cur;
          count++;
          bits = 0;
          cur = 0;
        }
      }
    }
    up = !up;
  }
  return count === total ? out : null;
}

// Splits the interleaved codewords into their blocks, corrects each, and returns the data codewords.
function correctBlocks(raw, version, level) {
  const [ecEach, ...groups] = EC_BLOCKS[version][level];
  const blocks = [];
  for (const [count, data] of groups) for (let k = 0; k < count; k++) blocks.push({ data, cw: new Array(data + ecEach) });
  const shortData = blocks[0].data;
  let o = 0;
  for (let i = 0; i < shortData; i++) for (const b of blocks) b.cw[i] = raw[o++];
  for (const b of blocks) if (b.data > shortData) b.cw[shortData] = raw[o++];
  for (let i = 0; i < ecEach; i++) for (const b of blocks) b.cw[b.data + i] = raw[o++];
  const out = [];
  for (const b of blocks) {
    if (!correct(b.cw, ecEach)) return null;
    for (let i = 0; i < b.data; i++) out.push(b.cw[i]);
  }
  return out;
}

function utf8(bytes) {
  if (typeof TextDecoder === 'function') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    } catch {}
  }
  return String.fromCharCode(...bytes);
}
function shiftJis(bytes) {
  try {
    return new TextDecoder('shift_jis').decode(new Uint8Array(bytes));
  } catch {
    return '?'.repeat(bytes.length / 2);
  }
}

// The data's segments, one after another, as text. null: it doesn't add up.
function parseData(bytes, version) {
  const total = bytes.length * 8;
  let pos = 0;
  const read = (k) => {
    if (pos + k > total) throw new RangeError('past the end');
    let v = 0;
    for (let i = 0; i < k; i++, pos++) v = (v << 1) | ((bytes[pos >> 3] >> (7 - (pos & 7))) & 1);
    return v;
  };
  const size = version < 10 ? 0 : version < 27 ? 1 : 2; // which character count lengths
  let text = '';
  try {
    while (pos + 4 <= total) {
      const mode = read(4);
      if (mode === 0) break; // the end
      if (mode === 1) {
        // numeric: 3 digits in 10 bits, the last 1 or 2 in 4 or 7
        let count = read([10, 12, 14][size]);
        for (; count >= 3; count -= 3) {
          const v = read(10);
          if (v > 999) return null;
          text += String(v).padStart(3, '0');
        }
        if (count === 2) {
          const v = read(7);
          if (v > 99) return null;
          text += String(v).padStart(2, '0');
        } else if (count === 1) {
          const v = read(4);
          if (v > 9) return null;
          text += v;
        }
      } else if (mode === 2) {
        // alphanumeric: 2 characters in 11 bits, a last one in 6
        let count = read([9, 11, 13][size]);
        for (; count >= 2; count -= 2) {
          const v = read(11);
          if (v >= 45 * 45) return null;
          text += ALNUM[(v / 45) | 0] + ALNUM[v % 45];
        }
        if (count === 1) {
          const v = read(6);
          if (v >= 45) return null;
          text += ALNUM[v];
        }
      } else if (mode === 4) {
        const count = read([8, 16, 16][size]);
        const b = [];
        for (let i = 0; i < count; i++) b.push(read(8));
        text += utf8(b);
      } else if (mode === 8) {
        // kanji: 13 bits each, back to Shift JIS
        const count = read([8, 10, 12][size]);
        const b = [];
        for (let i = 0; i < count; i++) {
          const v = read(13);
          let s = (((v / 0xc0) | 0) << 8) | v % 0xc0;
          s += s < 0x1f00 ? 0x8140 : 0xc140;
          b.push(s >> 8, s & 0xff);
        }
        text += shiftJis(b);
      } else if (mode === 7) {
        // ECI: which character set (the bytes are read as UTF-8 whatever it says)
        const first = read(8);
        if ((first & 0x80) === 0x80) read((first & 0xc0) === 0x80 ? 8 : 16);
      } else if (mode === 3) read(16); // structured append: this is part of several codes
      else if (mode === 9) read(8); // FNC1, second position
      else if (mode !== 5) return null; // (5: FNC1, first position, nothing to read)
    }
  } catch {
    return null;
  }
  return text;
}

// A grid of modules already read (1 = dark, row by row, size x size) -> the text, or null.
export function decodeMatrix(m, n) {
  const version = (n - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > MAX_VERSION) return null;
  const format = readFormat(m, n);
  if (format < 0) return null;
  const level = LEVEL[format >> 3];
  const [ecEach, ...groups] = EC_BLOCKS[version][level];
  let total = 0;
  for (const [count, data] of groups) total += count * (data + ecEach);
  const raw = readCodewords(m, n, version, MASKS[format & 7], total);
  if (!raw) return null;
  const data = correctBlocks(raw, version, level);
  return data ? parseData(data, version) : null;
}

// ---------------------------------------------------------------- black and white
// Each 8 x 8 block of pixels gets a threshold from the blocks around it (5 x 5), so a shadow or a
// glare across the code doesn't matter. A block with almost no contrast takes its neighbours' level.
// -> { img: 1 for dark, 0 for light, a byte a pixel; thr: each block's threshold; bw: blocks across }
function binarize(lum, w, h) {
  const B = 8;
  const bw = Math.ceil(w / B);
  const bh = Math.ceil(h / B);
  const maxX = w - B;
  const maxY = h - B;
  const black = new Int32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    const y0 = Math.min(by * B, maxY);
    for (let bx = 0; bx < bw; bx++) {
      const x0 = Math.min(bx * B, maxX);
      let sum = 0;
      let min = 255;
      let max = 0;
      for (let yy = 0; yy < B; yy++) {
        let o = (y0 + yy) * w + x0;
        for (let xx = 0; xx < B; xx++, o++) {
          const p = lum[o];
          sum += p;
          if (p < min) min = p;
          if (p > max) max = p;
        }
      }
      let level = sum >> 6;
      if (max - min <= 24) {
        level = min >> 1;
        if (by > 0 && bx > 0) {
          const near = (black[(by - 1) * bw + bx] + 2 * black[by * bw + bx - 1] + black[(by - 1) * bw + bx - 1]) >> 2;
          if (min < near) level = near;
        }
      }
      black[by * bw + bx] = level;
    }
  }
  const out = new Uint8Array(w * h);
  const thr = new Uint8Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    const y0 = Math.min(by * B, maxY);
    const top = Math.min(Math.max(by, 2), bh - 3);
    for (let bx = 0; bx < bw; bx++) {
      const x0 = Math.min(bx * B, maxX);
      const left = Math.min(Math.max(bx, 2), bw - 3);
      let sum = 0;
      for (let z = -2; z <= 2; z++) {
        const r = (top + z) * bw + left;
        sum += black[r - 2] + black[r - 1] + black[r] + black[r + 1] + black[r + 2];
      }
      const t = (sum / 25) | 0;
      thr[by * bw + bx] = t;
      for (let yy = 0; yy < B; yy++) {
        let o = (y0 + yy) * w + x0;
        for (let xx = 0; xx < B; xx++, o++) out[o] = lum[o] <= t ? 1 : 0;
      }
    }
  }
  return { img: out, thr, bw, bh };
}

// ---------------------------------------------------------------- the three big squares
// dark, light, dark, light, dark at 1:1:3:1:1, each run within half a module (or `slack` of one)
function crossRatio(s, slack = 0.5, least = 7) {
  let total = 0;
  for (let i = 0; i < 5; i++) {
    if (!s[i]) return false;
    total += s[i];
  }
  if (total < least) return false;
  const m = total / 7;
  const v = m * slack;
  return Math.abs(m - s[0]) < v && Math.abs(m - s[1]) < v && Math.abs(3 * m - s[2]) < 3 * v && Math.abs(m - s[3]) < v && Math.abs(m - s[4]) < v;
}
// A blurred, tilted square goes black and white with its edges shifted: the dark ring wider and the
// light ring narrower, or the other way. Each ring and the gap inside it still make 2 modules together.
function pairRatio(s) {
  let total = 0;
  for (let i = 0; i < 5; i++) {
    if (!s[i]) return false;
    total += s[i];
  }
  if (total < 7) return false;
  const m = total / 7;
  for (const i of [0, 1, 3, 4]) if (s[i] < 0.25 * m || s[i] > 1.8 * m) return false;
  return Math.abs(s[2] - 3 * m) < 1.5 * m && Math.abs(s[0] + s[1] - 2 * m) < 0.7 * m && Math.abs(s[3] + s[4] - 2 * m) < 0.7 * m;
}

// The pattern counted along one line through (x, y), in step (dx, dy): its middle along that line, or NaN.
function crossCheck(img, w, h, x, y, dx, dy, maxCount, total) {
  const s = [0, 0, 0, 0, 0];
  const at = (k) => {
    const xx = x + dx * k;
    const yy = y + dy * k;
    return xx >= 0 && yy >= 0 && xx < w && yy < h ? img[yy * w + xx] : -1;
  };
  let k = 0;
  while (at(k) === 1) {
    s[2]++;
    k--;
  }
  if (at(k) === -1) return NaN;
  while (at(k) === 0 && s[1] <= maxCount) {
    s[1]++;
    k--;
  }
  if (at(k) === -1 || s[1] > maxCount) return NaN;
  while (at(k) === 1 && s[0] <= maxCount) {
    s[0]++;
    k--;
  }
  if (s[0] > maxCount) return NaN;
  k = 1;
  while (at(k) === 1) {
    s[2]++;
    k++;
  }
  if (at(k) === -1) return NaN;
  while (at(k) === 0 && s[3] < maxCount) {
    s[3]++;
    k++;
  }
  if (at(k) === -1 || s[3] >= maxCount) return NaN;
  while (at(k) === 1 && s[4] < maxCount) {
    s[4]++;
    k++;
  }
  if (s[4] >= maxCount) return NaN;
  const t = s[0] + s[1] + s[2] + s[3] + s[4];
  // much bigger or smaller than across: not the same thing
  if (5 * Math.abs(t - total) >= 2 * total || !(crossRatio(s) || pairRatio(s))) return NaN;
  return (dx ? x : y) + k - s[4] - s[3] - s[2] / 2;
}

// the same pattern on the diagonal through (x, y), more loosely
function crossDiagonal(img, w, h, x, y) {
  const s = [0, 0, 0, 0, 0];
  const at = (k) => {
    const xx = x + k;
    const yy = y + k;
    return xx >= 0 && yy >= 0 && xx < w && yy < h ? img[yy * w + xx] : -1;
  };
  let k = 0;
  for (; at(k) === 1; k--) s[2]++;
  for (; at(k) === 0; k--) s[1]++;
  for (; at(k) === 1; k--) s[0]++;
  for (k = 1; at(k) === 1; k++) s[2]++;
  for (; at(k) === 0; k++) s[3]++;
  for (; at(k) === 1; k++) s[4]++;
  return crossRatio(s, 0.75) || pairRatio(s);
}

// A row's run fits: check it down the column, across again and diagonally, then add it to what's found
// (or to a match already there, averaging). True if it was one.
function foundCenter(img, w, h, s, y, end, found) {
  const total = s[0] + s[1] + s[2] + s[3] + s[4];
  const rowX = end - s[4] - s[3] - s[2] / 2;
  // down through the middle (or a pixel either side: noise can break one line), then across again
  // where that puts the middle (or a line or two off it)
  let cx = rowX;
  let cy = NaN;
  for (const d of [0, -1, 1]) {
    cy = crossCheck(img, w, h, (rowX + d) | 0, y, 0, 1, s[2], total);
    if (!Number.isNaN(cy)) break;
  }
  if (Number.isNaN(cy)) return false;
  for (const d of [0, -1, 1, -2, 2]) {
    cx = crossCheck(img, w, h, rowX | 0, (cy + d) | 0, 1, 0, s[2], total);
    if (!Number.isNaN(cx)) break;
  }
  if (Number.isNaN(cx) || !crossDiagonal(img, w, h, cx | 0, cy | 0)) return false;
  const ms = total / 7;
  for (const f of found) {
    if (Math.abs(cy - f.y) <= ms && Math.abs(cx - f.x) <= ms) {
      const d = Math.abs(ms - f.ms);
      if (d <= 1 || d <= f.ms) {
        const n = f.n + 1;
        f.x = (f.n * f.x + cx) / n;
        f.y = (f.n * f.y + cy) / n;
        f.ms = (f.n * f.ms + ms) / n;
        f.n = n;
        return true;
      }
    }
  }
  found.push({ x: cx, y: cy, ms, n: 1 });
  return true;
}

// Every place that looks like one of the big squares: {x, y, ms (module size, px), n (times seen)}.
// None under 2 pixels a module: noise makes those by the hundred, and a code that small can't be read.
const MIN_SQUARE = 14;
function findSquares(img, w, h) {
  const found = [];
  const s = [0, 0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    s.fill(0);
    let state = 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (img[row + x]) {
        if (state & 1) state++;
        s[state]++;
      } else if (state & 1) s[state]++;
      else if (state === 4) {
        if (crossRatio(s, 0.5, MIN_SQUARE) && foundCenter(img, w, h, s, y, x, found)) {
          state = 0;
          s.fill(0);
        } else {
          s[0] = s[2];
          s[1] = s[3];
          s[2] = s[4];
          s[3] = 1;
          s[4] = 0;
          state = 3;
        }
      } else s[++state]++;
    }
    if (state === 4 && crossRatio(s, 0.5, MIN_SQUARE)) foundCenter(img, w, h, s, y, w, found);
  }
  return found;
}

const dist2 = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

// The likeliest three squares to be one code's: about the same size, at the corners of a right angle
// with two equal sides. Up to three such, best first.
function bestThrees(found) {
  let pts = found.filter((f) => f.n >= 2);
  if (pts.length < 3) pts = found.slice();
  if (pts.length < 3) return [];
  pts = pts.sort((a, b) => b.n - a.n).slice(0, 12).sort((a, b) => a.ms - b.ms);
  const threes = [];
  for (let i = 0; i < pts.length - 2; i++) {
    for (let j = i + 1; j < pts.length - 1; j++) {
      for (let k = j + 1; k < pts.length; k++) {
        if (pts[k].ms > pts[i].ms * 1.6) break; // (sorted by size: the rest are bigger still)
        const d = [dist2(pts[i], pts[j]), dist2(pts[j], pts[k]), dist2(pts[i], pts[k])].sort((a, b) => a - b);
        if (d[0] < (10 * pts[i].ms) ** 2) continue; // too close together to be one code's
        const off = (Math.abs(d[2] - 2 * d[1]) + Math.abs(d[2] - 2 * d[0])) / d[2];
        if (off < 0.6) threes.push({ pts: [pts[i], pts[j], pts[k]], off });
      }
    }
  }
  return threes.sort((a, b) => a.off - b.off).slice(0, 3).map((t) => t.pts);
}

// [bottom left, top left, top right]: the top left is opposite the longest side, and the other two
// go round it the way they do in a code seen from the front
function orient([a, b, c]) {
  const ab = dist2(a, b);
  const bc = dist2(b, c);
  const ac = dist2(a, c);
  let bl;
  let tl;
  let tr;
  if (bc >= ab && bc >= ac) [tl, bl, tr] = [a, b, c];
  else if (ac >= bc && ac >= ab) [tl, bl, tr] = [b, a, c];
  else [tl, bl, tr] = [c, a, b];
  if ((tr.x - tl.x) * (bl.y - tl.y) - (tr.y - tl.y) * (bl.x - tl.x) < 0) [bl, tr] = [tr, bl];
  return [bl, tl, tr];
}

// How long a dark, light, dark run is from (fromX, fromY) toward (toX, toY): from a square's centre
// out through its middle, its light ring and its dark edge. NaN if it isn't there.
function runLength(img, w, fromX, fromY, toX, toY) {
  const steep = Math.abs(toY - fromY) > Math.abs(toX - fromX);
  if (steep) {
    [fromX, fromY] = [fromY, fromX];
    [toX, toY] = [toY, toX];
  }
  const dx = Math.abs(toX - fromX);
  const dy = Math.abs(toY - fromY);
  let err = Math.trunc(-dx / 2);
  const xs = fromX < toX ? 1 : -1;
  const ys = fromY < toY ? 1 : -1;
  let state = 0;
  const xLimit = toX + xs;
  for (let x = fromX, y = fromY; x !== xLimit; x += xs) {
    const rx = steep ? y : x;
    const ry = steep ? x : y;
    if ((state === 1) === (img[ry * w + rx] === 1)) {
      if (state === 2) return Math.hypot(x - fromX, y - fromY);
      state++;
    }
    err += dy;
    if (err > 0) {
      if (y === toY) break;
      y += ys;
      err -= dx;
    }
  }
  return state === 2 ? Math.hypot(toX + xs - fromX, toY - fromY) : NaN;
}
// ...and the other way from the centre too: the square's width along that line (7 modules)
function runBothWays(img, w, h, fromX, fromY, toX, toY) {
  let r = runLength(img, w, fromX, fromY, toX, toY);
  let scale = 1;
  let otherX = fromX - (toX - fromX);
  if (otherX < 0) {
    scale = fromX / (fromX - otherX);
    otherX = 0;
  } else if (otherX >= w) {
    scale = (w - 1 - fromX) / (otherX - fromX);
    otherX = w - 1;
  }
  let otherY = Math.trunc(fromY - (toY - fromY) * scale);
  scale = 1;
  if (otherY < 0) {
    scale = fromY / (fromY - otherY);
    otherY = 0;
  } else if (otherY >= h) {
    scale = (h - 1 - fromY) / (otherY - fromY);
    otherY = h - 1;
  }
  otherX = Math.trunc(fromX + (otherX - fromX) * scale);
  r += runLength(img, w, fromX, fromY, otherX, otherY);
  return r - 1;
}
function moduleAlong(img, w, h, p, q) {
  const a = runBothWays(img, w, h, p.x | 0, p.y | 0, q.x | 0, q.y | 0);
  const b = runBothWays(img, w, h, q.x | 0, q.y | 0, p.x | 0, p.y | 0);
  if (Number.isNaN(a)) return b / 7;
  if (Number.isNaN(b)) return a / 7;
  return (a + b) / 14;
}

// The small square near the bottom right corner, looked for where the other three put it (g, which
// also gives a module's step across, u, and down, v, there): the spot within 6 modules that best fits
// its pattern (a dark middle, a light ring, a dark ring).
function findAlignment(img, w, h, g, ms) {
  const { x: ex, y: ey, ux, uy, vx, vy } = g;
  const R = 6 * ms;
  const step = Math.max(1, ms / 3);
  const score = (x, y) => {
    let s = 0;
    for (let b = -2; b <= 2; b++) {
      for (let a = -2; a <= 2; a++) {
        const px = Math.round(x + a * ux + b * vx);
        const py = Math.round(y + a * uy + b * vy);
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        if (img[py * w + px] === (Math.max(Math.abs(a), Math.abs(b)) === 1 ? 0 : 1)) s++;
      }
    }
    return s;
  };
  let best = -1;
  let bx = 0;
  let by = 0;
  let bd = Infinity;
  for (let y = ey - R; y <= ey + R; y += step) {
    for (let x = ex - R; x <= ex + R; x += step) {
      const s = score(x, y);
      const d = (x - ex) ** 2 + (y - ey) ** 2;
      if (s > best || (s === best && d < bd)) [best, bx, by, bd] = [s, x, y, d];
    }
  }
  if (best < 21) return null;
  // the middle of the spots that fit as well, near that one
  let sx = 0;
  let sy = 0;
  let k = 0;
  for (let y = by - ms; y <= by + ms; y += step / 2) {
    for (let x = bx - ms; x <= bx + ms; x += step / 2) {
      if (score(x, y) === best) {
        sx += x;
        sy += y;
        k++;
      }
    }
  }
  return k ? { x: sx / k, y: sy / k } : { x: bx, y: by };
}

// Where a point of the code is, in modules from the top left square's centre (across, down), given the
// three squares (k modules apart) and that a code seen at an angle is smaller on its far side: each
// square's size says how far off it is (w), and the code is flat, so it's a projection of a parallelogram.
// -> the point, and a module's step across (ux, uy) and down (vx, vy) there
function place(tl, tr, bl, k) {
  const sane = (v) => (v > 0.6 && v < 1.6 ? v : 1);
  const wr = sane(tl.ms / tr.ms);
  const wb = sane(tl.ms / bl.ms);
  return (a, b) => {
    const fx = a / k;
    const fy = b / k;
    const wt = 1 + fx * (wr - 1) + fy * (wb - 1);
    return {
      x: (tl.x + fx * (wr * tr.x - tl.x) + fy * (wb * bl.x - tl.x)) / wt,
      y: (tl.y + fx * (wr * tr.y - tl.y) + fy * (wb * bl.y - tl.y)) / wt,
      ux: (tr.x - tl.x) / k / wt,
      uy: (tr.y - tl.y) / k / wt,
      vx: (bl.x - tl.x) / k / wt,
      vy: (bl.y - tl.y) / k / wt,
    };
  };
}

// Where the fourth corner may be when no small square shows it (a version 1 code, or one too blurred to
// find): where the other three put it, then up to 2 modules off that in steps of 2/3, nearest first.
const NUDGES = [];
for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) NUDGES.push([(2 * a) / 3, (2 * b) / 3]);
NUDGES.sort((p, q) => Math.hypot(p[0], p[1]) - Math.hypot(q[0], q[1]));

// the perspective that takes 4 points (module space) to 4 others (the frame): 8 unknowns
function homography(src, dst) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-9) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[8] / row[i]);
}

// Reads each module from the brightness at its middle and four points round it, against its block's
// threshold: one noisy pixel doesn't flip a module.
const SPOTS = [[0.5, 0.5], [0.35, 0.35], [0.65, 0.35], [0.35, 0.65], [0.65, 0.65]];
function sampleGrid(bin, lum, w, h, H, n) {
  const { thr, bw, bh } = bin;
  const m = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let sum = 0;
      let t = -1;
      for (const [sx, sy] of SPOTS) {
        const X = x + sx;
        const Y = y + sy;
        const d = H[6] * X + H[7] * Y + 1;
        const px = Math.floor((H[0] * X + H[1] * Y + H[2]) / d);
        const py = Math.floor((H[3] * X + H[4] * Y + H[5]) / d);
        if (px < 0 || py < 0 || px >= w || py >= h) {
          sum = -1;
          break;
        }
        sum += lum[py * w + px];
        if (t < 0) t = thr[Math.min(py >> 3, bh - 1) * bw + Math.min(px >> 3, bw - 1)];
      }
      m[y * n + x] = sum >= 0 && sum <= 5 * t ? 1 : 0;
    }
  }
  return m;
}

// ---------------------------------------------------------------- putting it together
export function decodeLuma(lum, w, h) {
  if (w < 40 || h < 40) return null;
  const bin = binarize(lum, w, h);
  const img = bin.img;
  for (const three of bestThrees(findSquares(img, w, h))) {
    const [bl, tl, tr] = orient(three);
    // modules across, from the squares' spacing and the module size (measured along the lines between
    // them, and from the squares' own runs: blur fattens one or the other); a code is 17 + 4 x version
    const span = (Math.sqrt(dist2(tl, tr)) + Math.sqrt(dist2(tl, bl))) / 2;
    const ests = [span / ((tl.ms + tr.ms + bl.ms) / 3) + 7];
    const along = (moduleAlong(img, w, h, tl, tr) + moduleAlong(img, w, h, tl, bl)) / 2;
    if (along >= 1) ests.push(span / along + 7);
    const off = (n) => Math.min(...ests.map((e) => Math.abs(n - e)));
    const ms = along >= 1 ? along : (tl.ms + tr.ms + bl.ms) / 3;
    const sizes = [];
    for (let v = 1; v <= MAX_VERSION; v++) if (off(17 + 4 * v) < 6) sizes.push(17 + 4 * v);
    sizes.sort((a, b) => off(a) - off(b));
    for (const n of sizes.slice(0, 3)) {
      const e = n - 3.5;
      const k = n - 7; // modules between the big squares' centres
      const at = place(tl, tr, bl, k);
      const fourth = [];
      if (n > 21) {
        const ap = findAlignment(img, w, h, at(k - 3, k - 3), ms);
        if (ap) fourth.push([[e - 3, e - 3], [ap.x, ap.y]]);
      }
      // no small square, or it didn't fit: the bottom right corner where the other three put it, with
      // and without perspective, and round about
      fourth.push([[e, e], [tr.x - tl.x + bl.x, tr.y - tl.y + bl.y]]);
      const g = at(k, k);
      for (const [a, b] of NUDGES) fourth.push([[e, e], [g.x + a * g.ux + b * g.vx, g.y + a * g.uy + b * g.vy]]);
      for (const [src, dst] of fourth) {
        const H = homography([[3.5, 3.5], [e, 3.5], src, [3.5, e]], [[tl.x, tl.y], [tr.x, tr.y], dst, [bl.x, bl.y]]);
        if (!H) continue;
        const text = decodeMatrix(sampleGrid(bin, lum, w, h, H, n), n);
        if (text != null) return text;
      }
    }
  }
  return null;
}

export function decodeQR(rgba, w, h) {
  const lum = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) lum[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  return decodeLuma(lum, w, h);
}

// Venues: what surrounds the court, beyond what game.js builds itself.
//   makeClouds({ cheap })                   - a few soft clouds in the outdoor sky: one draw call, drifting
//   makeIndoor({ cheap, shadows })          - a tournament arena: sport floor, sponsor boards with netting
//                                             on the fence line, raked stands with an instanced crowd, a
//                                             dark hall under a lighting rig, and `look`, the light, fog
//                                             and background game.js switches to while it shows
//   makeScoreboard({ cheap, width, venue }) - the score on a board in the scene, placed for either venue
//   applyLook(look, { scene, hemi, sun })   - puts a look on game.js's own scene and lights, and hands
//                                             back the one it replaced (so switching back is the same call)
// Units are metres, y is up, the court is centred at the origin with the net along x, and the player
// stands at +z looking toward -z. Everything is built once: nothing here allocates per frame.
//
// game.js's applyMaterials() swaps every MeshStandardMaterial for a Lambert copy when the graphics tier
// drops, and that copy keeps colour and map but nothing custom. So only plain surfaces here use the
// Standard material (on High); anything special (the crowd's moving shader, the glowing boards, the
// beams, the clouds) is Basic, Lambert or a ShaderMaterial, which that swap leaves alone.
import * as THREE from 'three';

export const VENUES = [
  { id: 'outdoor', name: 'Outdoor' },
  { id: 'indoor', name: 'Indoor' },
];

// the court and its fence, as game.js has them. The ball bounces off the fence lines up to FENCE_H,
// so anything solid here stands on those lines or outside them.
const HALF_L = 6.705;
const FENCE_X = 7.55;
const FENCE_Z = 13.205;
const FENCE_H = 3;
const EYE = 1.6; // the player's eyes, near enough: what the clouds and boards turn to face

const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';
const D2R = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
// seeded random (as game.js's srand), so a venue is the same on every load
function seeded(seed) {
  let s = seed;
  return (a = 0, b = 1) => {
    s = (s * 16807) % 2147483647;
    return a + ((s - 1) / 2147483646) * (b - a);
  };
}

// the physically based material on High, Lambert on the cheap tiers (as game.js's litMat)
function litMat(p, cheap) {
  if (!cheap) return new THREE.MeshStandardMaterial(p);
  const { roughness, metalness, ...rest } = p;
  return new THREE.MeshLambertMaterial(rest);
}

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d') };
}
function canvasTex(c, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// several geometries as one (the attributes the first one has), so static pieces are one draw call
function mergeGeometries(list) {
  const indexed = list.every((g) => g.index);
  const parts = indexed ? list : list.map((g) => (g.index ? g.toNonIndexed() : g));
  const out = new THREE.BufferGeometry();
  for (const name of Object.keys(parts[0].attributes)) {
    const size = parts[0].attributes[name].itemSize;
    const arr = new Float32Array(parts.reduce((n, g) => n + g.attributes[name].count * size, 0));
    let o = 0;
    for (const g of parts) {
      arr.set(g.attributes[name].array, o);
      o += g.attributes[name].count * size;
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  if (indexed) {
    const index = [];
    let base = 0;
    for (const g of parts) {
      for (const i of g.index.array) index.push(i + base);
      base += g.attributes.position.count;
    }
    out.setIndex(index);
  }
  return out;
}

// placed once and never moved: skip the matrix update every frame
function fixed(o) {
  o.updateMatrix();
  o.matrixAutoUpdate = false;
  return o;
}

function disposer(group) {
  return () =>
    group.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [].concat(o.material || [])) {
        for (const v of Object.values(m)) if (v && v.isTexture) v.dispose();
        m.dispose();
      }
    });
}

// ---------------------------------------------------------------- the look
// Background, fog, hemisphere light and sun: puts `look` on game.js's own scene and lights and returns
// the look it replaced, in the same shape, so switching back is the same call with what it returned.
export function applyLook(look, { scene, hemi, sun }) {
  const was = {
    background: scene.background,
    fog: scene.fog ? { color: scene.fog.color.getHex(), near: scene.fog.near, far: scene.fog.far } : null,
    hemi: hemi ? { sky: hemi.color.getHex(), ground: hemi.groundColor.getHex(), intensity: hemi.intensity } : null,
    sun: sun ? { color: sun.color.getHex(), intensity: sun.intensity, position: sun.position.toArray() } : null,
  };
  if ('background' in look) scene.background = look.background;
  if (look.fog && scene.fog) {
    scene.fog.color.set(look.fog.color);
    scene.fog.near = look.fog.near;
    scene.fog.far = look.fog.far;
  }
  if (look.hemi && hemi) {
    hemi.color.set(look.hemi.sky);
    hemi.groundColor.set(look.hemi.ground);
    hemi.intensity = look.hemi.intensity;
  }
  if (look.sun && sun) {
    sun.color.set(look.sun.color);
    sun.intensity = look.sun.intensity;
    sun.position.fromArray(look.sun.position);
  }
  return was;
}

// ---------------------------------------------------------------- clouds (outdoors)
// Soft, low-contrast clouds well out beyond the trees, mostly to the sides: straight ahead, above the far
// court, is where the ball flies against the sky, so the few that drift through there thin out to almost
// nothing. One mesh of camera-facing quads on one small texture; they circle the court very slowly and
// come round again behind you, where they are faded right out.

const CLOUD_TOP = [255, 255, 255];
const CLOUD_UNDER = [192, 205, 220]; // a slightly grey-blue underside

// Four clouds, each a strip a quarter of the texture tall, drawn as blurred puffs and then shaded: white
// on top, greyer the more cloud there is above. Written out as a texture with plain (not premultiplied)
// alpha, so the soft edges filter cleanly against the sky instead of picking up a dark fringe.
function cloudTexture(size) {
  const W = size;
  const S = size / 4;
  const { g } = makeCanvas(W, size);
  const R = seeded(1234);
  const puff = (x, y, rx, ry, a) => {
    g.save();
    g.translate(x, y);
    g.scale(1, ry / rx);
    const grd = g.createRadialGradient(0, 0, 0, 0, 0, rx);
    grd.addColorStop(0, `rgba(255,255,255,${a.toFixed(3)})`);
    grd.addColorStop(0.5, `rgba(255,255,255,${(a * 0.55).toFixed(3)})`);
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(-rx, -rx, rx * 2, rx * 2);
    g.restore();
  };
  const mid = (u, c = 0.5, w = 0.5) => clamp(1 - Math.abs(u - c) / w, 0, 1); // 1 at c, 0 a width w away
  for (let row = 0; row < 4; row++) {
    const top = row * S;
    if (row === 0) {
      // a low heap: a flat base, rounded on top, highest in the middle
      for (let i = 0; i < 7; i++) puff(W * (0.2 + i * 0.1), top + S * 0.66, S * 0.34, S * 0.1, 0.3);
      for (let i = 0; i < 16; i++) {
        const u = R(0.2, 0.8);
        const k = mid(u) ** 0.6;
        const r = S * (0.1 + 0.11 * k) * R(0.8, 1.12);
        puff(W * u, top + S * (0.62 - 0.24 * k * R(0.4, 1)), r, r * 0.78, R(0.28, 0.46));
      }
    } else if (row === 1) {
      // a long, broken, flat bank
      for (let i = 0; i < 24; i++) {
        const u = R(0.08, 0.92);
        const r = S * R(0.12, 0.21) * (0.6 + 0.4 * mid(u));
        puff(W * u, top + S * (0.52 + R(-0.1, 0.08)), r, r * 0.55, R(0.2, 0.34));
      }
    } else if (row === 2) {
      // wisps: thin streaks along a gentle curve
      for (let i = 0; i < 30; i++) {
        const u = R(0.06, 0.94);
        const y = 0.5 + Math.sin(u * Math.PI * 1.4 + 0.5) * 0.12 + R(-0.05, 0.05);
        const rx = W * R(0.04, 0.08) * (0.5 + 0.5 * mid(u));
        puff(W * u, top + S * y, rx, S * R(0.05, 0.09), R(0.14, 0.26));
      }
    } else {
      // two small heaps side by side
      for (const cu of [0.33, 0.66]) {
        puff(W * cu, top + S * 0.66, S * 0.4, S * 0.09, 0.26);
        for (let i = 0; i < 9; i++) {
          const u = cu + R(-0.11, 0.11);
          const k = mid(u, cu, 0.12);
          const r = S * (0.08 + 0.1 * k) * R(0.85, 1.1);
          puff(W * u, top + S * (0.6 - 0.2 * k * R(0.4, 1)), r, r * 0.8, R(0.28, 0.42));
        }
      }
    }
  }
  const src = g.getImageData(0, 0, W, size).data;
  const data = new Uint8Array(W * size * 4);
  for (let x = 0; x < W; x++) {
    let above = 0;
    for (let y = 0; y < size; y++) {
      if (y % S === 0) above = 0; // each strip is its own cloud
      const a = src[(y * W + x) * 4 + 3] / 255;
      above += a / (S * 0.28);
      const k = smoothstep(0.2, 1.4, above) * 0.9;
      const o = ((size - 1 - y) * W + x) * 4; // a DataTexture's first row is its bottom
      for (let ch = 0; ch < 3; ch++) data[o + ch] = Math.round(CLOUD_TOP[ch] + (CLOUD_UNDER[ch] - CLOUD_TOP[ch]) * k);
      data[o + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, W, size);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

// azimuth (degrees from straight ahead, + to the right), distance, height, width (m), which cloud
// (texture strip), how opaque, mirrored. 100-180 m out, 25-60 m up: inside the camera's far plane (220).
const CLOUD_SPOTS = [
  [-31, 165, 30, 60, 1, 0.55, 0],
  [-50, 130, 44, 46, 0, 0.6, 1],
  [-72, 175, 36, 68, 2, 0.5, 0],
  [-97, 120, 52, 46, 3, 0.55, 0],
  [-124, 150, 40, 58, 1, 0.5, 1],
  [-152, 140, 48, 54, 0, 0.5, 0],
  [29, 170, 34, 64, 2, 0.5, 1],
  [47, 140, 28, 52, 0, 0.6, 0],
  [68, 115, 48, 44, 1, 0.55, 1],
  [93, 160, 38, 64, 3, 0.5, 1],
  [121, 135, 56, 50, 2, 0.5, 0],
  [153, 165, 42, 60, 1, 0.5, 1],
];
const CLOUD_WRAP = 2.85; // rad: past this they come round on the other side (behind you, faded out)

export function makeClouds({ cheap = false } = {}) {
  const R = seeded(77);
  const tex = cloudTexture(cheap ? 256 : 512);
  const n = CLOUD_SPOTS.length;
  const clouds = CLOUD_SPOTS.map(([az, r, h, w, row, o, flip]) => ({
    a: az * D2R,
    r,
    h,
    w,
    hh: (w / 4) * R(1, 1.15), // the strips are 4:1
    row,
    o,
    flip,
    spin: R(0.0014, 0.0022), // rad/s: some 0.1 degrees a second
  }));

  const pos = new Float32Array(n * 4 * 3);
  const col = new Float32Array(n * 4 * 4).fill(1);
  const uv = new Float32Array(n * 4 * 2);
  const index = [];
  clouds.forEach((k, i) => {
    const vTop = 1 - k.row / 4 - 0.002;
    const vBot = 1 - (k.row + 1) / 4 + 0.002;
    const [u0, u1] = k.flip ? [1, 0] : [0, 1];
    uv.set([u0, vTop, u1, vTop, u0, vBot, u1, vBot], i * 8);
    const b = i * 4;
    index.push(b, b + 2, b + 1, b + 1, b + 2, b + 3);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 4));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(index);
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    fog: false,
    toneMapped: false, // like the sky behind them, which is drawn as is
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'clouds';
  mesh.frustumCulled = false; // the quads move: the bounds would go stale
  mesh.renderOrder = -1; // before the see-through fence and nets, whatever their distance
  fixed(mesh);
  const group = new THREE.Group();
  group.name = 'clouds';
  group.add(mesh);

  // how much of a cloud shows at an azimuth: thinned out straight ahead (where the ball flies against the
  // sky) and gone behind you, where they wrap round
  const fade = (a) => {
    const x = Math.abs(a);
    return (0.12 + 0.88 * smoothstep(0.34, 0.62, x)) * (1 - smoothstep(2.3, 2.75, x));
  };

  function place() {
    for (let i = 0; i < n; i++) {
      const k = clouds[i];
      const sa = Math.sin(k.a);
      const ca = Math.cos(k.a);
      const cx = sa * k.r;
      const cz = -ca * k.r;
      // turned to face the court, and tipped back to face the eye below
      const e = Math.atan2(k.h - EYE, k.r);
      const se = Math.sin(e);
      const ce = Math.cos(e);
      const rx = (ca * k.w) / 2;
      const rz = (sa * k.w) / 2;
      const ux = (-se * sa * k.hh) / 2;
      const uy = (ce * k.hh) / 2;
      const uz = (se * ca * k.hh) / 2;
      pos.set(
        [
          cx - rx + ux, k.h + uy, cz - rz + uz, // top left
          cx + rx + ux, k.h + uy, cz + rz + uz, // top right
          cx - rx - ux, k.h - uy, cz - rz - uz, // bottom left
          cx + rx - ux, k.h - uy, cz + rz - uz, // bottom right
        ],
        i * 12
      );
      const alpha = k.o * fade(k.a);
      for (let v = 0; v < 4; v++) col[(i * 4 + v) * 4 + 3] = alpha;
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
  }
  place();

  return {
    group,
    update(dt) {
      for (const k of clouds) {
        k.a += k.spin * dt;
        if (k.a > CLOUD_WRAP) k.a -= CLOUD_WRAP * 2;
      }
      place();
    },
    dispose: disposer(group),
  };
}

// ---------------------------------------------------------------- the arena (indoors)

const HALL = { x: 19.5, z: 25.5, y: 16 }; // half width, half length, roof height
const BARRIER_H = 0.9;
const BARRIER_T = 0.12;
const ROW = { d: 0.85, h: 0.42, first: 0.5 }; // a row of the stands: depth, rise, and the first one's height
const TRUSS_Y = 12.2;
const RIG_X = 5.2; // the two rows of court lights hang outside the sidelines, never straight over the ball
const BEAM_FROM_Z = -4; // ...and only lights this far forward send a beam down: none behind the far baseline

// Made-up sponsors only. The far end's boards are dimmed: they sit right behind where the ball flies.
const ADS = [
  { name: 'PHONE PICKLEBALL', sub: 'INDOOR OPEN', bg: '#0b1a33', fg: '#ffffff', ac: '#ff7a1a', mark: 'ball' },
  { name: 'DINKWELL', sub: 'SPORTS WATER', bg: '#0a3a49', fg: '#eafcff', ac: '#45d6ff', mark: 'drop' },
  { name: 'VELLORO', sub: 'MUTUAL BANK', bg: '#3a0f1f', fg: '#fff1f4', ac: '#ff5d7a', mark: 'bars' },
  { name: 'NORTHQUILL', sub: 'PADDLES', bg: '#17191f', fg: '#ffffff', ac: '#ffb21a', mark: 'quill' },
  { name: 'BRISALTA', sub: 'AIRWAYS', bg: '#0d2c5c', fg: '#eef5ff', ac: '#7fb6ff', mark: 'wing' },
  { name: 'CORALVINE', sub: 'SPORT CLINIC', bg: '#2a1c46', fg: '#f6f0ff', ac: '#c3a8ff', mark: 'ring' },
  { name: 'PINEWICK', sub: 'OUTFITTERS', bg: '#1f3424', fg: '#f2fff4', ac: '#ff9a52', mark: 'pine' },
];
const PLAIN_CELL = 7; // the last cell of the atlas is plain dark: the boards' tops and backs

function drawMark(g, kind, x, y, s, color) {
  g.save();
  g.translate(x, y);
  g.fillStyle = color;
  g.strokeStyle = color;
  g.lineWidth = s * 0.14;
  g.beginPath();
  if (kind === 'ball') {
    g.arc(0, 0, s * 0.45, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgba(0,0,0,0.35)';
    for (const [dx, dy] of [[-0.15, -0.12], [0.16, -0.05], [-0.04, 0.17], [0.05, -0.27]]) {
      g.beginPath();
      g.arc(dx * s, dy * s, s * 0.06, 0, Math.PI * 2);
      g.fill();
    }
  } else if (kind === 'drop') {
    g.moveTo(0, -s * 0.48);
    g.quadraticCurveTo(s * 0.42, s * 0.05, 0, s * 0.45);
    g.quadraticCurveTo(-s * 0.42, s * 0.05, 0, -s * 0.48);
    g.fill();
  } else if (kind === 'bars') {
    for (let i = 0; i < 3; i++) g.rect(-s * 0.4 + i * s * 0.3, -s * (0.15 + i * 0.15), s * 0.2, s * (0.6 + i * 0.15));
    g.fill();
  } else if (kind === 'quill') {
    g.moveTo(-s * 0.1, s * 0.45);
    g.lineTo(s * 0.4, -s * 0.45);
    g.lineTo(s * 0.12, -s * 0.45);
    g.lineTo(-s * 0.38, s * 0.45);
    g.fill();
  } else if (kind === 'wing') {
    g.moveTo(-s * 0.45, s * 0.2);
    g.lineTo(0, -s * 0.3);
    g.lineTo(s * 0.45, s * 0.2);
    g.lineTo(s * 0.25, s * 0.2);
    g.lineTo(0, -s * 0.05);
    g.lineTo(-s * 0.25, s * 0.2);
    g.fill();
  } else if (kind === 'ring') {
    g.arc(0, 0, s * 0.36, 0, Math.PI * 2);
    g.stroke();
  } else {
    g.moveTo(0, -s * 0.48);
    g.lineTo(s * 0.4, s * 0.32);
    g.lineTo(-s * 0.4, s * 0.32);
    g.fill();
    g.fillRect(-s * 0.06, s * 0.3, s * 0.12, s * 0.18);
  }
  g.restore();
}

// writes `text` at (x, y) no wider than maxW: smaller first, then cut short
function fitText(g, text, x, y, maxW, size, weight = 800) {
  let s = size;
  g.font = `${weight} ${s}px ${FONT}`;
  while (g.measureText(text).width > maxW && s > size * 0.6) {
    s *= 0.94;
    g.font = `${weight} ${s}px ${FONT}`;
  }
  let t = text;
  while (t.length > 1 && g.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
  g.fillText(t, x, y);
  return g.measureText(t).width;
}

// the sponsor boards: 2 x 4 cells of 4:1, the last one plain
function adAtlas(cheap) {
  const W = cheap ? 512 : 1024;
  const cw = W / 2;
  const ch = cw / 4;
  const { c, g } = makeCanvas(W, ch * 4);
  for (let i = 0; i < 8; i++) {
    const x = (i % 2) * cw;
    const y = Math.floor(i / 2) * ch;
    g.save();
    g.translate(x, y);
    if (i === PLAIN_CELL) {
      g.fillStyle = '#121519';
      g.fillRect(0, 0, cw, ch);
      g.restore();
      continue;
    }
    const ad = ADS[i];
    g.fillStyle = ad.bg;
    g.fillRect(0, 0, cw, ch);
    // a thin accent line along the bottom, and a dark frame (which also keeps the cells apart in the mipmaps)
    g.fillStyle = ad.ac;
    g.fillRect(0, ch * 0.88, cw, ch * 0.05);
    g.strokeStyle = 'rgba(0,0,0,0.55)';
    g.lineWidth = ch * 0.08;
    g.strokeRect(0, 0, cw, ch);
    drawMark(g, ad.mark, ch * 0.62, ch * 0.46, ch * 0.62, ad.ac);
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    g.fillStyle = ad.fg;
    const left = ch * 1.12;
    const w = fitText(g, ad.name, left, ch * 0.42, cw - left - ch * 0.25, ch * 0.44, 800);
    g.fillStyle = ad.ac;
    fitText(g, ad.sub, left + 2, ch * 0.73, Math.max(w, cw * 0.4), ch * 0.16, 700);
    g.restore();
  }
  const tex = canvasTex(c);
  tex.anisotropy = 4;
  return tex;
}
// the texture coordinates of an atlas cell, pulled in a little from its edges
function cellUV(i) {
  const col = i % 2;
  const row = Math.floor(i / 2);
  const m = 0.004;
  return { u0: col / 2 + m, u1: (col + 1) / 2 - m, v0: 1 - (row + 1) / 4 + m, v1: 1 - row / 4 - m };
}

// The sides of the fence: n points from the line toward the court, and a board reads left to right from
// the court along d = (n.z, -n.x).
const FENCE_SIDES = [
  { n: [0, 1], c: [0, -FENCE_Z], len: FENCE_X * 2, segs: 4 }, // far end
  { n: [0, -1], c: [0, FENCE_Z], len: FENCE_X * 2, segs: 4 }, // near end, behind you
  { n: [1, 0], c: [-FENCE_X, 0], len: FENCE_Z * 2, segs: 7 }, // left
  { n: [-1, 0], c: [FENCE_X, 0], len: FENCE_Z * 2, segs: 7 }, // right
];
// how bright the boards are at z: full down the sides, dimmed behind the far baseline (a factor on the
// linear colour: 0.14 looks about 40% as bright)
const boardTone = (z) => 1 - 0.86 * smoothstep(-HALF_L, -FENCE_Z, z);

// Low boards on the fence line (their inner face is the line), sponsor panels facing the court, and ribbon
// boards along the backs of the side stands. Self-lit like LED boards, so Basic: one draw call for all.
function buildBoards(cheap, standBacks) {
  const pos = [];
  const uvs = [];
  const cols = [];
  // a quad from corners a b (bottom, left to right) c d (top, right to left), with a colour per side
  const quad = (a, b, cc, d, t, ka, kb) => {
    const P = [a, b, cc, a, cc, d];
    const T = [[t.u0, t.v0], [t.u1, t.v0], [t.u1, t.v1], [t.u0, t.v0], [t.u1, t.v1], [t.u0, t.v1]];
    const K = [ka, kb, kb, ka, kb, ka];
    for (let i = 0; i < 6; i++) {
      pos.push(...P[i]);
      uvs.push(...T[i]);
      cols.push(K[i], K[i], K[i]);
    }
  };
  const plain = cellUV(PLAIN_CELL);
  const plainMid = { u0: (plain.u0 + plain.u1) / 2, u1: (plain.u0 + plain.u1) / 2, v0: (plain.v0 + plain.v1) / 2, v1: (plain.v0 + plain.v1) / 2 };
  let ad = 1;
  for (const s of FENCE_SIDES) {
    const [nx, nz] = s.n;
    const dx = nz;
    const dz = -nx;
    const L = s.len / s.segs;
    const x0 = s.c[0] - (dx * s.len) / 2;
    const z0 = s.c[1] - (dz * s.len) / 2;
    for (let i = 0; i < s.segs; i++) {
      const ax = x0 + dx * L * i;
      const az = z0 + dz * L * i;
      const bx = ax + dx * L;
      const bz = az + dz * L;
      const ka = boardTone(az);
      const kb = boardTone(bz);
      // the event's own board in the middle of each side, the sponsors round it
      const cell = i === Math.floor(s.segs / 2) ? 0 : (ad++ % 6) + 1;
      quad([ax, 0, az], [bx, 0, bz], [bx, BARRIER_H, bz], [ax, BARRIER_H, az], cellUV(cell), ka, kb);
      // the top and the back, plain
      const ox = -nx * BARRIER_T;
      const oz = -nz * BARRIER_T;
      quad([ax, BARRIER_H, az], [bx, BARRIER_H, bz], [bx + ox, BARRIER_H, bz + oz], [ax + ox, BARRIER_H, az + oz], plainMid, 1, 1);
      quad([bx + ox, 0, bz + oz], [ax + ox, 0, az + oz], [ax + ox, BARRIER_H, az + oz], [bx + ox, BARRIER_H, bz + oz], plainMid, 1, 1);
    }
  }
  // ribbon boards along the top of the side stands' back walls, a little dimmer
  for (const b of standBacks) {
    const segs = Math.round(b.len / 2.2);
    const L = b.len / segs;
    for (let i = 0; i < segs; i++) {
      const ax = b.x0 + b.dx * L * i;
      const az = b.z0 + b.dz * L * i;
      const bx = ax + b.dx * L;
      const bz = az + b.dz * L;
      const cell = i % 3 === 1 ? 0 : (ad++ % 6) + 1;
      quad([ax, b.y, az], [bx, b.y, bz], [bx, b.y + 0.55, bz], [ax, b.y + 0.55, az], cellUV(cell), 0.3, 0.3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ map: adAtlas(cheap), vertexColors: true, toneMapped: false, side: THREE.DoubleSide })
  );
  mesh.name = 'boards';
  return fixed(mesh);
}

// See-through netting above the boards, up to the height the ball bounces off the fence line, on thin
// poles with a cable along the top.
function buildNetting() {
  const { c, g } = makeCanvas(32, 32);
  g.fillStyle = 'rgba(8,10,14,0.8)';
  g.fillRect(0, 0, 32, 3);
  g.fillRect(0, 0, 3, 32);
  const tex = canvasTex(c, true);
  const CELL = 0.06; // m: the mesh of the net (fine: from more than a few metres away it is a faint veil)
  const pos = [];
  const uvs = [];
  const posts = [];
  const cables = [];
  for (const s of FENCE_SIDES) {
    const [nx, nz] = s.n;
    const dx = nz;
    const dz = -nx;
    const ax = s.c[0] - (dx * s.len) / 2;
    const az = s.c[1] - (dz * s.len) / 2;
    const bx = ax + dx * s.len;
    const bz = az + dz * s.len;
    const P = [[ax, BARRIER_H, az], [bx, BARRIER_H, bz], [bx, FENCE_H, bz], [ax, BARRIER_H, az], [bx, FENCE_H, bz], [ax, FENCE_H, az]];
    const u1 = s.len / CELL;
    const v0 = BARRIER_H / CELL;
    const v1 = FENCE_H / CELL;
    const T = [[0, v0], [u1, v0], [u1, v1], [0, v0], [u1, v1], [0, v1]];
    for (let i = 0; i < 6; i++) {
      pos.push(...P[i]);
      uvs.push(...T[i]);
    }
    // poles at the board joints, just outside the line
    const ox = -nx * 0.05;
    const oz = -nz * 0.05;
    for (let i = 0; i <= s.segs; i++) {
      const t = (i / s.segs) * s.len;
      posts.push([ax + dx * t + ox, az + dz * t + oz]);
    }
    cables.push({ x: s.c[0] + ox, z: s.c[1] + oz, alongX: Math.abs(dx) > 0.5, len: s.len });
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  const net = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide })
  );
  net.name = 'netting';

  const frame = new THREE.InstancedMesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshBasicMaterial({ color: 0x1a1e24 }),
    posts.length + cables.length
  );
  frame.name = 'netting-frame';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  let i = 0;
  const poleH = FENCE_H + 0.05 - BARRIER_H;
  for (const [x, z] of posts) frame.setMatrixAt(i++, m.compose(p.set(x, BARRIER_H + poleH / 2, z), q, sc.set(0.045, poleH, 0.045)));
  for (const k of cables) {
    sc.set(k.alongX ? k.len : 0.025, 0.025, k.alongX ? 0.025 : k.len);
    frame.setMatrixAt(i++, m.compose(p.set(k.x, FENCE_H, k.z), q, sc));
  }
  return [fixed(net), fixed(frame)];
}

// The stands: n points from the stand toward the court; front is the first row's distance from the
// court's centre line; tone how bright its seats and people are (the far end is kept dark, behind the
// opponent). Aisles are where nobody sits.
const STANDS = [
  { n: [-1, 0], front: FENCE_X + 1.3, length: 24.8, rows: 9, tone: 0.6, aisles: [-6.2, 6.2] }, // right side
  { n: [1, 0], front: FENCE_X + 1.3, length: 24.8, rows: 9, tone: 0.6, aisles: [-6.2, 6.2] }, // left side
  { n: [0, 1], front: FENCE_Z + 1.4, length: 14.4, rows: 7, tone: 0.2, aisles: [-3.6, 3.6], far: true }, // far end
  { n: [0, -1], front: FENCE_Z + 1.4, length: 14.4, rows: 7, tone: 0.6, aisles: [-3.6, 3.6] }, // near end
];

const SHIRTS = ['#c43c3c', '#2f62b0', '#e6e6e2', '#26282c', '#3f9460', '#e0902c', '#6c52a8', '#1f8094', '#b5b8bd',
  '#8f2c50', '#d8c45a', '#4a6f94', '#f4f2ee', '#7d3c22', '#ff7a1a', '#7b5cff', '#2c3e6b', '#9a4a8a', '#3a3f47'];
const SKINS = ['#f3d0b0', '#e8b791', '#d8a074', '#c58550', '#a8693e', '#8a5230', '#6c3d22', '#4b2a18'];
const HAIRS = ['#16110d', '#2a1c12', '#3e2a1c', '#5e3f26', '#8a6440', '#c4a26a', '#7d7d7d', '#cfc8ba', '#1a1a1a'];

// raked rows as boxes (one instanced draw), and where everyone sits
function buildStands(cheap, R) {
  const boxes = [];
  const seats = [];
  const backs = [];
  for (const st of STANDS) {
    const [nx, nz] = st.n;
    const ox = -nx; // outward, away from the court
    const oz = -nz;
    const dx = nz; // along the stand
    const dz = -nx;
    const alongX = Math.abs(dx) > 0.5;
    const base = new THREE.Color(st.far ? 0x14181e : 0x2a313b);
    for (let k = 0; k < st.rows; k++) {
      const d0 = st.front + k * ROW.d;
      const top = ROW.first + k * ROW.h;
      const dm = d0 + ROW.d / 2;
      boxes.push({
        p: [ox * dm, top / 2, oz * dm],
        s: alongX ? [st.length, top, ROW.d] : [ROW.d, top, st.length],
        c: base.clone().multiplyScalar(k % 2 ? 0.92 : 1.04),
      });
      for (let s = -st.length / 2 + 0.36; s <= st.length / 2 - 0.36; s += 0.55) {
        if (st.aisles.some((a) => Math.abs(s - a) < 0.6)) continue;
        const along = s + R(-0.04, 0.04);
        const d = d0 + 0.3;
        seats.push({ x: ox * d + dx * along, y: top, z: oz * d + dz * along, n: st.n, tone: st.tone, far: !!st.far });
      }
    }
    // the back wall, a little higher than the top row's heads; the side stands carry a ribbon board on it
    const dEnd = st.front + st.rows * ROW.d + 0.15;
    const hTop = ROW.first + (st.rows - 1) * ROW.h + 1.25;
    boxes.push({
      p: [ox * dEnd, hTop / 2, oz * dEnd],
      s: alongX ? [st.length + 0.3, hTop, 0.3] : [0.3, hTop, st.length + 0.3],
      c: base.clone().multiplyScalar(0.8),
    });
    if (!alongX) {
      // (the side stands) the face toward the court, read left to right from there
      const fx = ox * (dEnd - 0.16);
      const fz = oz * (dEnd - 0.16);
      backs.push({ x0: fx - (dx * st.length) / 2, z0: fz - (dz * st.length) / 2, dx, dz, len: st.length, y: hTop - 0.62 });
    }
  }
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), litMat({ color: 0xffffff, roughness: 0.9 }, cheap), boxes.length);
  mesh.name = 'stands';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  boxes.forEach((b, i) => {
    mesh.setMatrixAt(i, m.compose(p.fromArray(b.p), q, sc.fromArray(b.s)));
    mesh.setColorAt(i, b.c);
  });
  return { mesh: fixed(mesh), seats, backs };
}

// One seated spectator, facing +z, the seat at the origin: a box body, arms, legs over the step's edge
// and a 20-sided head. 52 corners in all: boxes share their corners, since flat shading works the faces
// out per pixel. aPart picks the colour (0 shirt, 1 skin, 2 hair, 3 trousers), aArm marks an arm (-1, 1).
function personGeometry() {
  const parts = [];
  const piece = (positions, index, part, arm = 0) => {
    const g = new THREE.BufferGeometry();
    const n = positions.length / 3;
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(Array.isArray(part) ? part : new Array(n).fill(part), 1));
    g.setAttribute('aArm', new THREE.Float32BufferAttribute(new Array(n).fill(arm), 1));
    g.setIndex(index);
    g.computeVertexNormals();
    parts.push(g);
  };
  const box = (w, h, d, x, y, z, part, arm) => {
    const p = [];
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) p.push(x + (sx * w) / 2, y + (sy * h) / 2, z + (sz * d) / 2);
    piece(p, [0, 1, 3, 0, 3, 2, 4, 6, 7, 4, 7, 5, 0, 4, 5, 0, 5, 1, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 5, 7, 1, 7, 3], part, arm);
  };
  box(0.38, 0.5, 0.22, 0, 0.29, -0.03, 0); // body
  box(0.085, 0.44, 0.085, -0.235, 0.28, -0.02, 1, -1); // arms, hanging from the shoulders (y 0.5)
  box(0.085, 0.44, 0.085, 0.235, 0.28, -0.02, 1, 1);
  box(0.34, 0.13, 0.42, 0, 0.065, 0.17, 3); // thighs, out over the edge of the step
  box(0.3, 0.44, 0.12, 0, -0.2, 0.36, 3); // shins, down to the step below
  // the head: an icosahedron, hair on top and round the back
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [-1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, 0, 0, -1, t, 0, 1, t, 0, -1, -t, 0, 1, -t, t, 0, -1, t, 0, 1, -t, 0, -1, -t, 0, 1];
  const len = Math.hypot(1, t);
  const hp = [];
  const hair = [];
  for (let i = 0; i < 12; i++) {
    const x = v[i * 3] / len;
    const y = v[i * 3 + 1] / len;
    const z = v[i * 3 + 2] / len;
    hp.push(x * 0.105, 0.665 + y * 0.125, z * 0.11);
    hair.push(y > 0.3 || (z < -0.4 && y > -0.3) ? 2 : 1);
  }
  piece(hp, [0, 11, 5, 0, 5, 1, 0, 1, 7, 0, 7, 10, 0, 10, 11, 1, 5, 9, 5, 11, 4, 11, 10, 2, 10, 7, 6, 7, 1, 8,
    3, 9, 4, 3, 4, 2, 3, 2, 6, 3, 6, 8, 3, 8, 9, 4, 9, 5, 2, 4, 11, 6, 2, 10, 8, 6, 7, 9, 8, 1], hair);
  return mergeGeometries(parts);
}

// The crowd: one instanced draw for everyone. Idle, they sway a little in their seats; a cheer makes the
// ones it reaches bounce and throw their arms up, then settle. All of it is worked out in the vertex
// shader from two numbers (the time, and how loud the cheer is), so a frame costs the CPU nothing.
function buildCrowd(seats, R) {
  const people = seats.filter(() => R() > 0.09); // a few empty seats
  const count = people.length;
  const geo = personGeometry();
  const aCrowd = new Float32Array(count * 4);
  const aSkin = new Float32Array(count * 3);
  const aHair = new Float32Array(count * 3);
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name = 'crowd';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  const grey = new THREE.Color();
  const pick = (list) => list[Math.floor(R(0, list.length))];
  // dimmer than the court; at the far end darker still, and greyer: low contrast behind the ball
  const tint = (hex, s, out) => {
    out.set(hex);
    if (s.far) out.lerp(grey.setScalar(out.r * 0.3 + out.g * 0.59 + out.b * 0.11), 0.45);
    return out.multiplyScalar(s.tone * R(0.8, 1.05));
  };
  const up = new THREE.Vector3(0, 1, 0);
  people.forEach((s, i) => {
    // facing the court, turned a little toward its middle
    const fx = s.n[0] - s.x * 0.025;
    const fz = s.n[1] - s.z * 0.025;
    q.setFromAxisAngle(up, Math.atan2(fx, fz) + R(-0.12, 0.12));
    const k = R() < 0.06 ? R(0.72, 0.82) : R(0.92, 1.07); // a few children
    mesh.setMatrixAt(i, m.compose(p.set(s.x, s.y, s.z), q, sc.setScalar(k)));
    mesh.setColorAt(i, tint(pick(SHIRTS), s, c));
    tint(pick(SKINS), s, c).toArray(aSkin, i * 3);
    tint(R() < 0.15 ? pick(SHIRTS) : pick(HAIRS), s, c).toArray(aHair, i * 3); // some caps
    aCrowd.set([R(), R(0, 0.85), R(0.3, 1.2), R()], i * 4); // phase, cheer threshold, sway, style
  });
  geo.setAttribute('aCrowd', new THREE.InstancedBufferAttribute(aCrowd, 4));
  geo.setAttribute('aSkin', new THREE.InstancedBufferAttribute(aSkin, 3));
  geo.setAttribute('aHair', new THREE.InstancedBufferAttribute(aHair, 3));

  const uniforms = { uTime: { value: 0 }, uCheer: { value: 0 } };
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.uniforms.uCheer = uniforms.uCheer;
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uCheer;
attribute vec4 aCrowd; // phase, cheer threshold, sway, style: all 0..1
attribute vec3 aSkin;
attribute vec3 aHair;
attribute float aPart; // 0 shirt, 1 skin, 2 hair, 3 trousers
attribute float aArm; // -1 left arm, 1 right arm, 0 the rest`
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
vColor.rgb = aPart < 0.5 ? instanceColor.rgb : aPart < 1.5 ? aSkin : aPart < 2.5 ? aHair : vec3(0.03, 0.035, 0.045);`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float ph = aCrowd.x * 6.2832;
  float on = smoothstep(aCrowd.y, aCrowd.y + 0.18, uCheer); // how much this one is cheering
  if (aArm != 0.0) {
    // arms swing forward and up from the shoulder, then out into a V, pumping a little
    vec3 sh = vec3(aArm * 0.235, 0.5, -0.02);
    vec3 o = transformed - sh;
    float a = -0.3 - on * (2.2 + 0.55 * aCrowd.w + 0.3 * sin(uTime * 7.0 + ph + aArm));
    float c = cos(a), s = sin(a);
    o.yz = vec2(o.y * c - o.z * s, o.y * s + o.z * c);
    float sp = -aArm * on * 0.42;
    c = cos(sp); s = sin(sp);
    o.xy = vec2(o.x * c - o.y * s, o.x * s + o.y * c);
    transformed = sh + o;
  }
  // a slow sway in the seat, and a bounce when cheering
  float sw = sin(uTime * (0.8 + 0.7 * aCrowd.z) + ph) * 0.045 * aCrowd.z * (1.0 - 0.6 * on);
  float c = cos(sw), s = sin(sw);
  transformed.xy = vec2(transformed.x * c - transformed.y * s, transformed.x * s + transformed.y * c);
  transformed.y += on * (0.05 + (0.07 + 0.08 * aCrowd.w) * abs(sin(uTime * 6.5 + ph)));
}`
      );
  };
  mat.customProgramCacheKey = () => 'venue-crowd-1';
  mesh.frustumCulled = false; // it is all round you, and the vertex shader moves it
  fixed(mesh);

  let level = 0; // how loud it is now: what the shader sees
  let peak = 0; // where it is headed
  let hold = 0; // seconds it stays there
  let time = 0;
  const crowd = {
    mesh,
    count,
    // a cheer, 0..1: a small one moves some of them, 1 the whole crowd. It rises fast, holds a moment and
    // settles over a couple of seconds; a bigger one on top of it takes over.
    cheer(amount = 1) {
      const a = clamp(amount, 0, 1);
      if (!(a > 0)) return;
      peak = Math.max(peak, a);
      hold = Math.max(hold, 0.5 + a);
    },
    // every frame: dt seconds since the last, t the game clock (optional)
    update(dt, t) {
      time = t ?? time + dt;
      if (hold > 0) hold -= dt;
      else peak = Math.max(0, peak - dt * 0.7);
      level += (peak - level) * (1 - Math.exp(-dt * (peak > level ? 9 : 4)));
      uniforms.uTime.value = time;
      uniforms.uCheer.value = level;
    },
  };
  return crowd;
}

// The lighting rig: two trusses of court lights outside the sidelines, the house lights in the roof and
// the hangers between. Self-lit boxes in one instanced draw (the light itself is game.js's sun and sky).
function buildRig() {
  const parts = [];
  const add = (p, s, c) => parts.push({ p, s, c });
  for (const x of [-RIG_X, RIG_X]) {
    add([x, TRUSS_Y, 0], [0.45, 0.45, 26.5], 0x1b1f26);
    for (let z = -12; z <= 12; z += 4) {
      add([x, TRUSS_Y - 0.4, z], [0.62, 0.32, 0.5], 0x252a32); // the lamp's housing
      add([x, TRUSS_Y - 0.58, z], [0.54, 0.04, 0.42], 0xf2f7ff); // its face, glowing
    }
    for (const z of [-11, -3.5, 3.5, 11]) add([x, (TRUSS_Y + HALL.y) / 2, z], [0.03, HALL.y - TRUSS_Y, 0.03], 0x15181d);
  }
  for (const z of [-13.25, 0, 13.25]) add([0, TRUSS_Y, z], [RIG_X * 2, 0.36, 0.36], 0x1b1f26);
  // house lights, dimmer, over the whole hall
  for (let x = -15; x <= 15; x += 6) for (let z = -21; z <= 21; z += 6) add([x, HALL.y - 0.05, z], [1.4, 0.06, 0.4], 0x56606e);
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), parts.length);
  mesh.name = 'rig';
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const c = new THREE.Color();
  parts.forEach((b, i) => {
    mesh.setMatrixAt(i, m.compose(p.fromArray(b.p), q, sc.fromArray(b.s)));
    mesh.setColorAt(i, c.set(b.c));
  });
  return fixed(mesh);
}

// Soft shafts of light from the forward lamps down past the sidelines: additive, faint, brightest at the
// lamp and gone by the floor, and softest at their edges. Only lamps from BEAM_FROM_Z forward, and each
// tipped outward, so none of them crosses the court's middle or the far end behind the opponent.
function buildBeams(cheap) {
  const geos = [];
  const seg = cheap ? 12 : 20;
  const up = new THREE.Vector3(0, -1, 0);
  const dir = new THREE.Vector3();
  const q = new THREE.Quaternion();
  for (const x of [-RIG_X, RIG_X]) {
    for (let z = BEAM_FROM_Z; z <= 12; z += 4) {
      const top = new THREE.Vector3(x, TRUSS_Y - 0.6, z);
      dir.set(Math.sign(x) * 1.3, -top.y, 0);
      const len = dir.length();
      const g = new THREE.CylinderGeometry(0.26, 1.6, len, seg, 1, true);
      g.translate(0, -len / 2, 0);
      g.applyQuaternion(q.setFromUnitVectors(up, dir.normalize()));
      g.translate(top.x, top.y, top.z);
      geos.push(g);
    }
  }
  const mat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(0.78, 0.87, 1) }, uOpacity: { value: 0.3 } },
    vertexShader: `
      varying float vFade;
      varying float vFacing;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vFacing = abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
        vFade = uv.y; // 1 at the lamp, 0 at the floor
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uOpacity;
      varying float vFade;
      varying float vFacing;
      void main() {
        gl_FragColor = vec4(uColor, uOpacity * pow(vFade, 1.4) * vFacing * vFacing);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(mergeGeometries(geos), mat);
  mesh.name = 'beams';
  return fixed(mesh);
}

export function makeIndoor({ cheap = false, shadows = true } = {}) {
  const R = seeded(4242);
  const group = new THREE.Group();
  group.name = 'indoor';

  // The sport floor: inside the boards a fine-grained court surface (under game.js's court, which starts
  // at y 0.006), beyond them a plain dark floor under the stands.
  {
    const { c, g } = makeCanvas(128, 128);
    g.fillStyle = '#2b333d';
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 1500; i++) {
      const v = R(-1, 1);
      g.fillStyle = v > 0 ? `rgba(255,255,255,${(v * 0.05).toFixed(3)})` : `rgba(0,0,0,${(-v * 0.08).toFixed(3)})`;
      g.fillRect(Math.floor(R(0, 128)), Math.floor(R(0, 128)), 1 + Math.floor(R(0, 2)), 1 + Math.floor(R(0, 2)));
    }
    const tex = canvasTex(c, true);
    tex.anisotropy = 4;
    tex.repeat.set(FENCE_X, FENCE_Z); // 2 m a tile
    const runoff = new THREE.Mesh(new THREE.PlaneGeometry(FENCE_X * 2, FENCE_Z * 2), litMat({ map: tex, roughness: 0.82 }, cheap));
    runoff.name = 'runoff';
    runoff.rotation.x = -Math.PI / 2;
    runoff.position.y = 0.004;
    runoff.receiveShadow = !!shadows;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(HALL.x * 2, HALL.z * 2), litMat({ color: 0x15191f, roughness: 0.95 }, cheap));
    floor.name = 'hall-floor';
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.001;
    group.add(fixed(runoff), fixed(floor));
  }

  // the hall: walls and roof inside one box, darkest up in the roof. Not tone mapped: the filmic curve
  // would crush colours this dark to plain black, and the hall would read as a void.
  {
    const geo = new THREE.BoxGeometry(HALL.x * 2, HALL.y + 1, HALL.z * 2, 1, 6, 1);
    geo.translate(0, (HALL.y + 1) / 2 - 1, 0);
    const lo = new THREE.Color(0x171d27);
    const hi = new THREE.Color(0x07090d);
    const c = new THREE.Color();
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) c.lerpColors(lo, hi, smoothstep(0, HALL.y, pos.getY(i))).toArray(col, i * 3);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const hall = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, toneMapped: false }));
    hall.name = 'hall';
    group.add(fixed(hall));
  }

  const stands = buildStands(cheap, R);
  const crowd = buildCrowd(stands.seats, R);
  group.add(stands.mesh, crowd.mesh, buildBoards(cheap, stands.backs), ...buildNetting(), buildRig(), buildBeams(cheap));

  // Bright and cool on the court, dark beyond: game.js puts these on its own background, fog, sky light
  // and sun (its one shadow-casting light), here overhead so shadows fall short, under the players.
  const look = {
    background: new THREE.Color(0x06080c),
    fog: { color: 0x090d13, near: 18, far: 95 },
    hemi: { sky: 0xdde8ff, ground: 0x262c36, intensity: 1.25 },
    sun: { color: 0xf2f6ff, intensity: 2.7, position: [2, 20, 4] },
  };

  return { group, look, crowd, dispose: disposer(group) };
}

// ---------------------------------------------------------------- scoreboard
// Two big numbers under YOU and the opponent's name, a dot by whoever serves, and a short line of text,
// on a dark face that reads from the far end of the court. The canvas is drawn again only when set() is
// given something different.

// where each venue puts it: width (m, 2:1), bottom edge height, z of its face, tilt toward the player
const BOARD_SPOTS = {
  // on posts behind the far fence, clear above the opponent's head and the top of the fence
  outdoor: { width: 5.2, bottom: 3.75, z: -15.2, tilt: 0 },
  // hung from the roof in front of the far wall, just over the heads in the far stands (about 4.7 m up):
  // in view from the near baseline with the camera looking down the court, its top clear of the top of
  // the screen, and above anywhere the ball goes
  indoor: { width: 8, bottom: 5.6, z: -21.2, tilt: 0.09 },
};

const BOARD_YOU = '#ff8a2a';
const BOARD_THEM = '#b9a8ff';
const BOARD_SERVE = '#ffcc33';

function drawBoard(g, w, h, s) {
  g.fillStyle = '#04060a';
  g.fillRect(0, 0, w, h);
  const pad = h * 0.035;
  g.fillStyle = '#0a0f16';
  g.fillRect(pad, pad, w - pad * 2, h * 0.74 - pad);
  g.fillStyle = '#18212c';
  g.fillRect(w / 2 - h * 0.005, h * 0.12, h * 0.01, h * 0.54);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  // the names, with the serve dot on the outside of the server's
  const label = (text, cx, color, serving, side) => {
    g.fillStyle = color;
    const tw = fitText(g, text, cx, h * 0.15, w * 0.36, h * 0.13, 800);
    if (serving) {
      g.fillStyle = BOARD_SERVE;
      g.beginPath();
      g.arc(cx + side * (tw / 2 + h * 0.07), h * 0.15, h * 0.035, 0, Math.PI * 2);
      g.fill();
    }
  };
  label('YOU', w * 0.25, BOARD_YOU, s.server === 'P', -1);
  label(s.themName.toUpperCase(), w * 0.75, BOARD_THEM, s.server === 'A', 1);
  g.font = `800 ${h * 0.46}px ${FONT}`;
  g.fillStyle = '#fff4e8';
  g.fillText(String(s.you), w * 0.25, h * 0.45);
  g.fillStyle = '#f3efff';
  g.fillText(String(s.them), w * 0.75, h * 0.45);
  // the message line
  g.fillStyle = '#0d141d';
  g.fillRect(pad, h * 0.78, w - pad * 2, h * 0.22 - pad);
  if (s.msg) {
    g.fillStyle = '#d7e1ec';
    fitText(g, s.msg.toUpperCase(), w / 2, h * 0.885, w - pad * 6, h * 0.12, 700);
  }
}

export function makeScoreboard({ cheap = false, width, venue } = {}) {
  const spot = BOARD_SPOTS[venue] || null;
  const W = width || (spot && spot.width) || 5;
  const H = W / 2;
  const group = new THREE.Group();
  group.name = `scoreboard${venue ? '-' + venue : ''}`;

  const { c, g } = makeCanvas(cheap ? 512 : 1024, cheap ? 256 : 512);
  const tex = canvasTex(c);
  tex.anisotropy = 4;
  const screen = new THREE.Mesh(
    new THREE.PlaneGeometry(W, H),
    new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, fog: false })
  );
  screen.name = 'scoreboard-face';
  screen.position.z = 0.01;
  // the cabinet, and what holds it up: posts to the ground outdoors, cables to the roof indoors
  const parts = [new THREE.BoxGeometry(W + 0.24, H + 0.24, 0.3).translate(0, 0, -0.15)];
  if (venue === 'outdoor') {
    const centre = spot.bottom + H / 2;
    const h = spot.bottom + H * 0.8;
    for (const x of [-W * 0.32, W * 0.32]) parts.push(new THREE.CylinderGeometry(0.08, 0.1, h, 10).translate(x, h / 2 - centre, -0.38));
  } else if (venue === 'indoor') {
    const h = HALL.y - (spot.bottom + H);
    for (const x of [-W * 0.36, W * 0.36]) parts.push(new THREE.CylinderGeometry(0.02, 0.02, h, 6).translate(x, H / 2 + h / 2, -0.12));
  }
  const body = new THREE.Mesh(mergeGeometries(parts), litMat({ color: 0x15181d, roughness: 0.6, metalness: 0.3 }, cheap));
  body.name = 'scoreboard-body';
  group.add(fixed(screen), fixed(body));
  if (spot) {
    group.position.set(0, spot.bottom + H / 2, spot.z);
    group.rotation.x = spot.tilt;
  }

  let last = '';
  function set(s = {}) {
    const st = {
      you: s.you ?? 0,
      them: s.them ?? 0,
      themName: String(s.themName || 'CPU'),
      server: s.server ?? null,
      msg: String(s.msg ?? ''),
    };
    const key = JSON.stringify(st);
    if (key === last) return;
    last = key;
    drawBoard(g, c.width, c.height, st);
    tex.needsUpdate = true;
  }
  set();
  return { group, set, dispose: disposer(group) };
}

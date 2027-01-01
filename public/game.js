// Phone Pickleball — the monitor side.
// First-person court view, ball physics, rules and the opponent: the CPU, or a player on another
// desktop (online match). The phone only reports which way the paddle points, so an arm model turns
// that into shoulder -> elbow -> hand -> paddle.
import * as THREE from 'three';
import { makeSounds, courtEcho } from './sounds.js';

// ---------------------------------------------------------------- constants
const D2R = Math.PI / 180;
const HALF_W = 3.05; // court is 20 ft x 44 ft
const HALF_L = 6.705;
const KITCHEN = 2.13; // 7 ft non-volley zone
const NET_POST_X = 3.35;
const FENCE_X = HALF_W + 4.5;
const FENCE_Z = HALF_L + 6.5;
const FENCE_H = 3;
const G = 9.81;
const BALL_R = 0.037;
const BOUNCE_Y = 0.62; // vertical restitution
const BOUNCE_XZ = 0.8; // horizontal speed kept on bounce
const DT = 1 / 120; // physics step
const WIN_SCORE = 11;
const PLAYER_SPEED = 6.5; // m/s, auto-movement is generous
const PLAYER_ACCEL = 24; // m/s^2, keeps first-person movement smooth
const PLAYER_PADDLE_SCALE = 1.1;
const CPU_PADDLE_SCALE = 1.3; // drawn larger so it reads at the far end
const NEUTRAL_YAW = 30 * D2R; // paddle yaw at the auto-positioned contact spot: out in front, where you can see it
const PLAN_EXTEND = 0.85; // how much a typical swing straightens the arm, used to plan where to stand
// Low balls: pointing the paddle down bends your knees, lowering your whole body by up to this much
// (scaled by your height), so the paddle gets down to a ball near the ground.
const CROUCH_DROP = 0.4;
// View: how much the first-person camera takes in, top to bottom (degrees). Normal is the original.
// Picked on the phone (⚙ Settings, View) or with [ and ] on the monitor, and kept between visits. Wider
// shows more above you (high balls, lobs) and to the sides, with everything a little smaller. The chase
// view widens along with it.
const VIEW_WIDTHS = [
  { id: 'normal', name: 'Normal', fov: 66 },
  { id: 'wide', name: 'Wide', fov: 74 },
  { id: 'wider', name: 'Wider', fov: 82 },
  { id: 'widest', name: 'Widest', fov: 90 },
];
const VIEW_KEY = 'pb-view';
let viewWidth = VIEW_WIDTHS.find((w) => w.id === localStorage.getItem(VIEW_KEY)) || VIEW_WIDTHS[0];
const CHASE_FOV = 48; // at Normal
// A high ball coming (a pop-up to smash, a lob): the first-person camera looks up far enough to keep it
// at least this far inside the top of the screen.
const HIGH_BALL_MARGIN = 9 * D2R;
const UP = new THREE.Vector3(0, 1, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);

// CPU level (keys 1 2 3): how fast and accurate the opponent is.
//   aiPop   - chance it pops a ball up high and short (a smash for you, if you step in)
//   aiLob   - chance it lobs you when you've come up the court
//   aiSmash - chance it gets its paddle on your smash at all (it can only pop it back up)
//   aiOver  - chance it smashes a high ball of yours (a lob, a pop-up) out of the air: Pro only
// In training the same three levels set the ball machine:
//   feedGap  - seconds between one ball being done with and the next one fired
//   feedPace - how fast its balls come (1 = normal)
const ASSIST = {
  1: { name: 'Easy', aiSpeed: 3.4, aiErr: 0.9, aiMiss: 0.12, aiPop: 0.14, aiLob: 0.05, aiSmash: 0.15, aiOver: 0, feedGap: 2.1, feedPace: 0.9 },
  2: { name: 'Normal', aiSpeed: 4.3, aiErr: 0.6, aiMiss: 0.06, aiPop: 0.09, aiLob: 0.1, aiSmash: 0.3, aiOver: 0, feedGap: 1.4, feedPace: 1 },
  3: { name: 'Pro', aiSpeed: 5.4, aiErr: 0.35, aiMiss: 0.02, aiPop: 0.05, aiLob: 0.16, aiSmash: 0.45, aiOver: 0.85, feedGap: 1.0, feedPace: 1.12 },
};
let assist = ASSIST[2];

// Where you wait between shots. A swipe up on the phone (or W, or a real step toward the screen) moves you up
// one, a step back moves you back. Each point starts at the baseline. Up the court you take the ball
// out of the air (a volley), and a ball above your head is a smash.
const STANCES = [
  { name: 'Baseline', to: 'the baseline', z: 5.6 },
  { name: 'Mid-court', to: 'mid-court', z: 4.1 },
  { name: 'Net', to: 'the net', z: KITCHEN + 0.45 }, // just behind the kitchen line, where volleys are allowed
];
const VOLLEY_MIN = 0.45; // m: a ball lower than this (below the knees) is left to bounce
// A smash: a hard swing (SMASH_POWER, 0..1) at a ball above your head, or at shoulder height up at the net.
// It goes down into their court fast and kicks up off the ground.
const SMASH_Y = 1.6; // contact height for a smash (scaled by your height): above the shoulder, arm up
const SMASH_Y_NET = 1.42; // near the net, where you can hit down on lower balls
const SMASH_POWER = 0.35;

// Hit zone: how close your swing has to pass the ball (metres from the paddle face). Every hit needs a
// swing: the ball goes straight through a paddle that is held still. The player picks the size on the
// phone, or H / - / + on the monitor; it is kept between visits.
//   r     - a swing passing this close to the ball hits it. Normal (the default) is the game's original size.
//   bodyR - Large only: swinging as the ball reaches the space in front of your chest hits it too (0 = off)
const HIT_ZONES = [
  { id: 'large', name: 'Large', r: 0.65, bodyR: 0.5 },
  { id: 'normal', name: 'Normal', r: 0.42, bodyR: 0 },
  { id: 'small', name: 'Small', r: 0.3, bodyR: 0 },
  { id: 'tiny', name: 'Tiny', r: 0.2, bodyR: 0 },
];
const ZONE_KEY = 'pb-hitzone';
let zone = HIT_ZONES.find((z) => z.id === localStorage.getItem(ZONE_KEY)) || HIT_ZONES[1];
const SWING_MIN = 2.5; // m/s of paddle-head speed that counts as a swing (a gentle push for a dink is enough)
// How far out your arm is, measured by the phone (see reachIn): your hand has to go this much of the arm
// model's own way in and out. A little less than all of it: pulling all the way in, or pushing all the way
// out, then surely gets there, and what the count was out by is gone...
const REACH_SCALE = 0.85;
// ...and what a move goes past an end (arm straight, or pulled all the way in) is kept for at most this
// much of the way: a pull in right after a big push out still brings the paddle in.
const REACH_OVER_MAX = 0.15;
const SWING_WINDOW = 0.15; // s: a swing that ends just before the ball arrives still counts

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth01 = (x) => {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
};
// how far the knees bend for a paddle pitch: none until it points 30 deg down (so ordinary shots feel
// as before), all the way at 70 deg down
const crouchFor = (pitch) => smooth01((-pitch - 30 * D2R) / (40 * D2R));
const rand = (a, b) => a + Math.random() * (b - a);
const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 0.75;
const netHeightAt = (x) => 0.86 + 0.05 * Math.min(1, (x / NET_POST_X) ** 2);
const opp = (s) => (s === 'P' ? 'A' : 'P');
let seed = 11; // seeded random so the scenery is the same every load
function srand(a, b) {
  seed = (seed * 16807) % 2147483647;
  return a + ((seed - 1) / 2147483646) * (b - a);
}
function dirFromYawPitch(yaw, pitch, out = new THREE.Vector3()) {
  return out.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
}

// ---------------------------------------------------------------- graphics quality
// A smart TV puts a phone-class GPU behind a 4K screen, so everything here that costs per pixel has
// to give: drawing every device pixel, multisampling, soft shadow maps, the physically based
// materials. (The page over the court has nothing blurred or see-through for the same reason: the browser
// would work it out again every frame.) Three tiers, chosen from what the browser says it is running on, then eased down by what the frames actually cost — detection can be wrong, a slow
// frame cannot. Override with ?gfx=low|medium|high, Q on the monitor, or Graphics on the phone.
//   maxPixels   - the most pixels drawn per frame; the screen scales that up to fill itself
//   shadow      - shadow map size, 0 for none (soft discs stand in: see blobs)
//   shadowEvery - render the shadow map every Nth frame (it is a second pass over the scene)
//   cheap       - Lambert instead of the physically based material
//   fpsCap      - frames per second to aim for, 0 for as many as the screen offers
const GFX_TIERS = [
  { id: 'low', name: 'Low', maxPixels: 0.95e6, dprCap: 1, aa: false, shadow: 0, shadowEvery: 1, cheap: true, trees: 40, fpsCap: 30 },
  { id: 'medium', name: 'Medium', maxPixels: 2.1e6, dprCap: 1.5, aa: false, shadow: 1024, shadowEvery: 2, cheap: true, trees: 80, fpsCap: 0 },
  { id: 'high', name: 'High', maxPixels: Infinity, dprCap: 2, aa: true, shadow: 2048, shadowEvery: 1, cheap: false, trees: 80, fpsCap: 0 },
];
// Where the live adjustment can take a tier, cheapest-looking step first. It only ever goes down:
// a device that cannot hold the frame rate once will not later, and a picture that keeps changing
// quality is its own distraction. scale multiplies the tier's pixel budget (so 0.72 is about half
// the pixels); shadows false and fps 30 override the tier.
const GFX_LADDER = [
  { scale: 1, shadows: true, fps: 0 },
  { scale: 0.85, shadows: true, fps: 0 },
  { scale: 0.72, shadows: true, fps: 0 },
  { scale: 0.72, shadows: false, fps: 0 },
  { scale: 0.72, shadows: false, fps: 30 },
  { scale: 0.58, shadows: false, fps: 30 },
  { scale: 0.45, shadows: false, fps: 30 },
];
const GFX_KEY = 'pb-gfx';

// what GPU the browser will admit to, for the guess below
function gpuName() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return name;
  } catch {
    return '';
  }
}
function guessGfx() {
  const ua = navigator.userAgent;
  // the TVs and sticks that ship a browser: Tizen (Samsung), webOS (LG), Fire TV, Android TV and
  // Chromecast, VIDAA (Hisense), NetCast, Bravia, and HbbTV sets
  // (AFT… is a Fire TV model code, so that one is matched as written, not case-insensitively)
  if (/smart-?tv|tizen|web0s|webos|netcast|hbbtv|vidaa|bravia|aquos|viera|philipstv|googletv|android ?tv|crkey|\btv\b/i.test(ua) || /\bAFT[A-Z]{1,4}\b/.test(ua)) return 'low';
  // a big screen with no pointer and nothing to touch is a set-top box with a remote
  if (!navigator.maxTouchPoints && matchMedia('(pointer: none)').matches && screen.width >= 1280) return 'low';
  // a phone-class GPU behind a screen this size is a TV, a stick, or a tablet: same answer
  if (/\b(mali|adreno|powervr|videocore|vivante|tegra)\b/i.test(gpuName())) return 'low';
  if ((navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 2) return 'medium';
  return 'high';
}
const asked = (new URLSearchParams(location.search).get('gfx') || '').toLowerCase();
const byId = (id) => GFX_TIERS.find((t) => t.id === id);
let gfx = byId(asked) || byId(localStorage.getItem(GFX_KEY)) || byId(guessGfx()) || GFX_TIERS[2];
let gfxStep = 0;
let gfxNote = ''; // the resolution actually drawn, for the settings panel

// The physically based material is the expensive shader. Lambert is a fraction of it and, on
// surfaces this rough seen from this far, all but indistinguishable. Built this way from the start
// on the cheap tiers so those shaders are never even compiled (slow in a TV browser).
function litMat(p = {}) {
  if (!gfx.cheap) return new THREE.MeshStandardMaterial(p);
  const { roughness, metalness, ...rest } = p;
  return new THREE.MeshLambertMaterial(rest);
}

// ---------------------------------------------------------------- renderer / scene
const renderer = new THREE.WebGLRenderer({ antialias: gfx.aa, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, gfx.dprCap));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = gfx.shadow > 0;
renderer.shadowMap.type = THREE.PCFShadowMap; // three.js dropped the soft one, and it was the costly one
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
const skyTex = (() => {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 256;
  const g = c.getContext('2d');
  const grd = g.createLinearGradient(0, 0, 0, 256);
  grd.addColorStop(0, '#3f86c4');
  grd.addColorStop(0.6, '#9cc9e4');
  grd.addColorStop(1, '#d3e8ef');
  g.fillStyle = grd;
  g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
})();
scene.background = skyTex;
scene.fog = new THREE.Fog(0xc9e2ec, 28, 95);

const camera = new THREE.PerspectiveCamera(viewWidth.fov, window.innerWidth / window.innerHeight, 0.05, 220);
camera.position.set(0, 1.6, 6);
const camLook = new THREE.Vector3(0, 0.5, -1);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  applyGfx(); // sets the size, and with it how many pixels the tier allows
});

const hemi = new THREE.HemisphereLight(0xe8f4ff, 0x2d4a2a, 1.1);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(6, 16, 7);
sun.castShadow = gfx.shadow > 0;
sun.shadow.mapSize.set(gfx.shadow || 512, gfx.shadow || 512);
Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: 1, far: 50 });
sun.shadow.bias = -0.0004;
scene.add(sun);
// the sky, the haze and the light of the outdoor court (the indoor arena brings its own: see setVenue)
const OUTDOOR_LOOK = {
  background: skyTex,
  fog: { color: 0xc9e2ec, near: 28, far: 95 },
  hemi: { sky: 0xe8f4ff, ground: 0x2d4a2a, intensity: 1.1 },
  sun: { color: 0xffffff, intensity: 2.4, position: [6, 16, 7] },
};
// what only the outdoor court has: grass, the fence, the trees, the clouds
const outdoor = new THREE.Group();
scene.add(outdoor);

// ---------------------------------------------------------------- court
function flat(w, l, color, y, x = 0, z = 0, parent = scene) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), litMat({ color, roughness: 0.9 }));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, y, z);
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
flat(200, 200, 0x2f6b4f, 0, 0, 0, outdoor);
flat(FENCE_X * 2, FENCE_Z * 2, 0x3c8a66, 0.003, 0, 0, outdoor);
flat(HALF_W * 2, HALF_L * 2, 0x2a5d9c, 0.006);
flat(HALF_W * 2, KITCHEN, 0x4a86c8, 0.009, 0, KITCHEN / 2);
flat(HALF_W * 2, KITCHEN, 0x4a86c8, 0.009, 0, -KITCHEN / 2);
const LINE = 0.05;
const LY = 0.012;
const lineColor = 0xf4f4f0;
flat(HALF_W * 2 + LINE, LINE, lineColor, LY, 0, HALF_L);
flat(HALF_W * 2 + LINE, LINE, lineColor, LY, 0, -HALF_L);
flat(LINE, HALF_L * 2, lineColor, LY, HALF_W, 0);
flat(LINE, HALF_L * 2, lineColor, LY, -HALF_W, 0);
flat(HALF_W * 2, LINE, lineColor, LY, 0, KITCHEN);
flat(HALF_W * 2, LINE, lineColor, LY, 0, -KITCHEN);
flat(LINE, HALF_L - KITCHEN, lineColor, LY, 0, (HALF_L + KITCHEN) / 2);
flat(LINE, HALF_L - KITCHEN, lineColor, LY, 0, -(HALF_L + KITCHEN) / 2);

// net
{
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(20,20,20,0.9)';
  g.lineWidth = 3;
  g.strokeRect(0, 0, 32, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set((NET_POST_X * 2) / 0.05, 0.86 / 0.05);
  const net = new THREE.Mesh(
    new THREE.PlaneGeometry(NET_POST_X * 2, 0.86),
    litMat({ map: tex, transparent: true, alphaTest: 0.2, side: THREE.DoubleSide })
  );
  net.position.set(0, 0.43, 0);
  scene.add(net);
  const tape = new THREE.Mesh(new THREE.BoxGeometry(NET_POST_X * 2, 0.05, 0.02), litMat({ color: 0xffffff }));
  tape.position.set(0, 0.87, 0);
  tape.castShadow = true;
  scene.add(tape);
  for (const x of [-NET_POST_X, NET_POST_X]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.95, 12), litMat({ color: 0x1b1f24 }));
    post.position.set(x, 0.475, 0);
    post.castShadow = true;
    scene.add(post);
  }
}

// see-through chain-link fence, set well back from the court
function chainLinkMaterial(len, h) {
  const c = document.createElement('canvas');
  c.width = c.height = 32;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(214,222,228,1)';
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(0, 16);
  g.lineTo(16, 0);
  g.lineTo(32, 16);
  g.lineTo(16, 32);
  g.closePath();
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(len / 0.12, h / 0.12);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return litMat({
    map: tex,
    transparent: true,
    opacity: 0.5,
    depthWrite: false,
    side: THREE.DoubleSide,
    roughness: 0.6,
    metalness: 0.3,
  });
}
{
  const postMat = litMat({ color: 0x39414a, metalness: 0.4, roughness: 0.5 });
  const sides = [
    { len: FENCE_X * 2, x: 0, z: -FENCE_Z, rotY: 0 },
    { len: FENCE_X * 2, x: 0, z: FENCE_Z, rotY: 0 },
    { len: FENCE_Z * 2, x: -FENCE_X, z: 0, rotY: Math.PI / 2 },
    { len: FENCE_Z * 2, x: FENCE_X, z: 0, rotY: Math.PI / 2 },
  ];
  // Each chain-link panel keeps its own mesh (the texture repeats to its own length), but the 32 posts
  // and 4 rails are the same two shapes over and over: one instanced draw call each instead of 36.
  const posts = [];
  const rails = [];
  for (const s of sides) {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(s.len, FENCE_H), chainLinkMaterial(s.len, FENCE_H));
    mesh.position.set(s.x, FENCE_H / 2, s.z);
    mesh.rotation.y = s.rotY;
    outdoor.add(mesh);
    rails.push(s);
    const along = new THREE.Vector3(Math.cos(s.rotY), 0, -Math.sin(s.rotY)); // the side's own length, in world axes
    const n = Math.max(1, Math.round(s.len / 3));
    for (let i = 0; i <= n; i++) {
      const d = -s.len / 2 + (i * s.len) / n;
      posts.push(new THREE.Vector3(s.x + along.x * d, FENCE_H / 2, s.z + along.z * d));
    }
  }
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  const postIM = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.04, 0.04, FENCE_H, 8), postMat, posts.length);
  posts.forEach((p, i) => postIM.setMatrixAt(i, m.compose(p, q, one)));
  // a unit cylinder stretched to each side's length, then laid on its side and turned with the side
  const railIM = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.03, 0.03, 1, 8), postMat, rails.length);
  const lie = new THREE.Quaternion().setFromAxisAngle(AXIS_Z, Math.PI / 2);
  const at = new THREE.Vector3();
  const stretch = new THREE.Vector3();
  rails.forEach((s, i) => {
    q.setFromAxisAngle(AXIS_Y, s.rotY).multiply(lie);
    railIM.setMatrixAt(i, m.compose(at.set(s.x, FENCE_H, s.z), q, stretch.set(1, s.len, 1)));
  });
  outdoor.add(postIM, railIM);
}

// a ring of trees beyond the fence
{
  const n = gfx.trees;
  const trunks = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.14, 0.2, 1, 6),
    litMat({ color: 0x5b4130, roughness: 1 }),
    n
  );
  const crowns = new THREE.InstancedMesh(
    new THREE.ConeGeometry(1, 1, 8),
    litMat({ color: 0xffffff, roughness: 1, flatShading: true }),
    n
  );
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const color = new THREE.Color();
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + srand(-0.03, 0.03);
    const r = srand(21, 38);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r * 1.25;
    const h = srand(4, 8.5);
    const w = srand(1.1, 2.1);
    m.compose(new THREE.Vector3(x, h * 0.15, z), q, new THREE.Vector3(1, h * 0.3, 1));
    trunks.setMatrixAt(i, m);
    m.compose(new THREE.Vector3(x, h * 0.65, z), q, new THREE.Vector3(w, h * 0.7, w));
    crowns.setMatrixAt(i, m);
    crowns.setColorAt(i, color.setHSL(0.33 + srand(-0.04, 0.03), 0.42, srand(0.18, 0.28)));
  }
  outdoor.add(trunks, crowns);
}

// ---------------------------------------------------------------- venue: outdoors, or an indoor arena
// Outdoors: the court in a park, with grass, a chain-link fence, trees and a few slow clouds. Indoors:
// a tournament hall, with stands full of people round the court, a lighting rig and dark walls. Both
// have a scoreboard of the match in the scene. Picked on the start screen, with L on the monitor, or
// on the phone, and kept for next time. The scenery is venue.js, loaded alongside the game: until it
// is (or if it can't be), the court is outdoors, without clouds or a scoreboard.
const VENUE_KEY = 'pb-venue';
const VENUE_IDS = ['outdoor', 'indoor'];
const VENUE_NAMES = { outdoor: 'Outdoor', indoor: 'Indoor arena' };
const venue = {
  id: (() => {
    const asked = (new URLSearchParams(location.search).get('venue') || '').toLowerCase();
    if (VENUE_IDS.includes(asked)) return asked;
    const saved = localStorage.getItem(VENUE_KEY);
    return VENUE_IDS.includes(saved) ? saved : 'outdoor';
  })(),
  mod: null, // venue.js, once loaded
  tier: '', // what its pieces were made for: materials, shadows (they make their own: see applyMaterials)
  clouds: null,
  indoor: null, // made the first time it's wanted
  boards: {}, // a scoreboard for each venue, made with it
  board: null, // the one showing
  msg: '', // the scoreboard's line under the score
  shown: '', // what it shows now (it redraws only when that changes)
  cheer: 0, // how hard the crowd cheers for the point just won (see awardPoint)
};
import('./venue.js').then(
  (m) => {
    venue.mod = m;
    applyVenue();
  },
  (e) => console.warn('venue.js', e)
);

function applyLook(look) {
  scene.background = look.background;
  scene.fog.color.set(look.fog.color);
  scene.fog.near = look.fog.near;
  scene.fog.far = look.fog.far;
  hemi.color.set(look.hemi.sky);
  hemi.groundColor.set(look.hemi.ground);
  hemi.intensity = look.hemi.intensity;
  sun.color.set(look.sun.color);
  sun.intensity = look.sun.intensity;
  sun.position.fromArray(look.sun.position);
  if (renderer.shadowMap.enabled) renderer.shadowMap.needsUpdate = true;
}

// pieces of venue.js keep the materials they were made with (applyMaterials passes them by)
function venuePiece(group) {
  group.userData.ownMaterials = true;
  scene.add(group);
  return group;
}
function disposeTree(o) {
  o.removeFromParent();
  o.traverse((n) => {
    n.geometry?.dispose();
    for (const m of n.material ? [].concat(n.material) : []) {
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose();
    }
  });
}

function applyVenue() {
  const m = venue.mod;
  if (!m) return;
  const tier = `${gfx.cheap}/${gfx.shadow > 0}`;
  if (venue.tier !== tier) {
    // made for another tier: made again for this one
    for (const piece of [venue.clouds, venue.indoor, ...Object.values(venue.boards)]) if (piece) disposeTree(piece.group);
    venue.clouds = venue.indoor = null;
    venue.boards = {};
    venue.shown = '';
    venue.tier = tier;
  }
  const inside = venue.id === 'indoor';
  if (!inside && !venue.clouds) {
    venue.clouds = m.makeClouds({ cheap: gfx.cheap });
    venuePiece(venue.clouds.group);
  }
  if (inside && !venue.indoor) {
    venue.indoor = m.makeIndoor({ cheap: gfx.cheap, shadows: gfx.shadow > 0 });
    venuePiece(venue.indoor.group);
  }
  outdoor.visible = !inside;
  if (venue.clouds) venue.clouds.group.visible = !inside;
  if (venue.indoor) venue.indoor.group.visible = inside;
  applyLook(inside ? venue.indoor.look : OUTDOOR_LOOK);
  if (!venue.boards[venue.id]) {
    // it puts itself where the venue has it: outdoors on posts behind the far fence, its bottom edge
    // over the opponent's head; indoors hung from the roof over the far end. Either way it faces you.
    const b = m.makeScoreboard({ cheap: gfx.cheap, venue: venue.id });
    venue.boards[venue.id] = b;
    venuePiece(b.group);
    // the corners of its face, where they are in the court (it doesn't move): see watchBoard
    const face = b.group.getObjectByName('scoreboard-face');
    if (face) {
      b.group.updateMatrixWorld(true);
      const { width: fw, height: fh } = face.geometry.parameters;
      b.corners = [-1, 1].flatMap((sx) => [-1, 1].map((sy) => new THREE.Vector3((sx * fw) / 2, (sy * fh) / 2, 0).applyMatrix4(face.matrixWorld)));
    }
  }
  for (const [id, b] of Object.entries(venue.boards)) b.group.visible = id === venue.id;
  venue.board = venue.boards[venue.id];
  venue.shown = '';
  updateBoard();
}

function setVenue(id, say = true) {
  if (!VENUE_IDS.includes(id)) return;
  venue.id = id;
  localStorage.setItem(VENUE_KEY, id);
  document.body.dataset.venue = id; // (the shade behind the words is the colour of the place)
  applyVenue();
  syncOptions();
  if (say) echo(VENUE_NAMES[id]);
  send({ t: 'venue-state', venue: id });
}

// what the scoreboard shows: the match, or in training the balls in, of those fired (as the phone's card).
// Before either: who is coming to the net (see "across the net").
function updateBoard() {
  const b = venue.board;
  if (!b) return;
  const who = phase === 'play' ? null : stageWho();
  const s = who
    ? { you: 0, them: 0, themName: { cpu: 'CPU', friend: vsPeer() ? net.peerName : 'FRIEND', train: 'BALLS' }[who], server: null, msg: who === 'train' ? 'WARM-UP' : `FIRST TO ${WIN_SCORE}` }
    : train.on
    ? { you: train.inCount, them: train.balls, themName: 'BALLS', server: null, msg: venue.msg }
    : { you: match.you, them: match.cpu, themName: (screenNow === 'result' && result && result.who === 'friend' ? result.name : oppName()).toUpperCase(), server: match.over ? null : match.server, msg: venue.msg };
  const key = JSON.stringify(s);
  if (key === venue.shown) return;
  venue.shown = key;
  b.set(s);
}

// The score at the top of the screen steps aside while the board in the scene shows it, which it would
// sit over: the board across the screen, its score in view, big enough to read. Otherwise (the camera
// turned away, or the board far off and small) the score is back up there.
const BOARD_READABLE = 0.12; // of the screen's height (from -1 to 1): about 6%, the digits a third of it
const BOARD_DIGITS_TOP = 0.8; // how far up the board the top of its digits is (the names above may be cut)
const BOARD_SETTLE = 250; // ms: a change has to last this long (the camera bobs, and the score would blink)
const _bp = new THREE.Vector3();
let boardShown = false;
let boardFlipAt = 0;
function watchBoard(now) {
  const b = venue.board;
  let on = !!(b && b.corners && b.group.visible && screenNow === 'play' && !train.on);
  if (on) {
    let x0 = 1, x1 = -1, y0 = 1, y1 = -1;
    for (const c of b.corners) {
      _bp.copy(c).project(camera);
      if (_bp.z > 1) on = false; // (behind you)
      x0 = Math.min(x0, _bp.x);
      x1 = Math.max(x1, _bp.x);
      y0 = Math.min(y0, _bp.y);
      y1 = Math.max(y1, _bp.y);
    }
    on = on && x0 > -1 && x1 < 1 && y0 > -1 && y0 + BOARD_DIGITS_TOP * (y1 - y0) < 0.98 && y1 - y0 > BOARD_READABLE;
  }
  if (on === boardShown) {
    boardFlipAt = 0;
    return;
  }
  if (!boardFlipAt) boardFlipAt = now + BOARD_SETTLE;
  if (now < boardFlipAt) return;
  boardShown = on;
  boardFlipAt = 0;
  $('score').classList.toggle('byBoard', on);
}

// every frame drawn: the clouds drift, the crowd sways (and cheers a point)
function tickVenue(dt) {
  const cheer = venue.cheer;
  venue.cheer = 0; // (a point won outdoors isn't cheered later, indoors)
  if (venue.id === 'indoor' && venue.indoor) {
    if (cheer > 0) venue.indoor.crowd.cheer(cheer);
    venue.indoor.crowd.update(dt, clock);
  } else venue.clouds?.update(dt);
}

// ---------------------------------------------------------------- avatars
// The paddle: a raw-carbon face with a thin line mark, a silver edge guard that runs down into the
// throat, a black collar and a white wrapped grip. Built once, shared by both players. The origin is
// the hand (the grip runs up from it) and the face looks along the paddle's own Z.
const PADDLE = { halfW: 0.095, y0: 0.13, y1: 0.4, neck: 0.017, taper: 0.2, corner: 0.045 };
// the outline of the head, drawn `d` inside the true edge (negative: outside it)
function tracePaddle(path, d = 0) {
  const { y0, taper } = PADDLE;
  const w = PADDLE.halfW - d;
  const top = PADDLE.y1 - d;
  const n = PADDLE.neck - d * 0.6;
  const r = Math.max(0.005, PADDLE.corner - d);
  path.moveTo(n, y0);
  path.bezierCurveTo(n, y0 + 0.035, w, taper - 0.04, w, taper); // the throat swells out into the head
  path.lineTo(w, top - r);
  path.quadraticCurveTo(w, top, w - r, top);
  path.lineTo(-w + r, top);
  path.quadraticCurveTo(-w, top, -w, top - r);
  path.lineTo(-w, taper);
  path.bezierCurveTo(-w, taper - 0.04, -n, y0 + 0.035, -n, y0);
  path.closePath();
  return path;
}
// the face: charcoal carbon weave, and the mark in thin pale lines
function paddleFaceTexture() {
  const W = 512;
  const H = 728;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#434346';
  g.fillRect(0, 0, W, H);
  // a faint grain, so it doesn't read as flat plastic
  for (let i = 0; i < 9000; i++) {
    g.fillStyle = `rgba(${srand(0, 1) < 0.5 ? '255,255,255' : '0,0,0'},${srand(0.015, 0.05).toFixed(3)})`;
    g.fillRect(srand(0, W), srand(0, H), 2, 2);
  }
  const X = (u) => u * W;
  const Y = (v) => v * H;
  g.strokeStyle = 'rgba(232,234,236,0.92)';
  g.lineWidth = 3;
  g.lineCap = g.lineJoin = 'round';
  // the long diagonal, top middle down to the right edge
  g.beginPath();
  g.moveTo(X(0.46), Y(0.04));
  g.lineTo(X(0.99), Y(0.73));
  g.stroke();
  // the left stroke, turning back along its foot
  g.beginPath();
  g.moveTo(X(0.09), Y(0.15));
  g.lineTo(X(0.57), Y(0.7));
  g.lineTo(X(0.33), Y(0.7));
  g.stroke();
  // the open triangle tucked in beside it
  g.beginPath();
  g.moveTo(X(0.05), Y(0.465));
  g.arcTo(X(0.21), Y(0.465), X(0.11), Y(0.64), 12);
  g.arcTo(X(0.11), Y(0.64), X(0.5), Y(0.655), 12);
  g.lineTo(X(0.5), Y(0.655));
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
// the grip: white overgrip, its edge winding round
function paddleGripTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = '#f1f1ef';
  g.fillRect(0, 0, 64, 256);
  g.strokeStyle = 'rgba(120,124,130,0.75)';
  g.lineWidth = 2.5;
  for (let y = -32; y < 256; y += 32) {
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(64, y + 32); // one turn of the wrap: the lines meet round the back
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}
let paddleParts = null;
function buildPaddleParts() {
  const { halfW, y0, y1 } = PADDLE;
  // the face, with the picture stretched over the head's own box (front and back)
  const FACE_T = 0.012;
  const faceGeo = new THREE.ExtrudeGeometry(tracePaddle(new THREE.Shape(), 0.002), { depth: FACE_T, bevelEnabled: false, curveSegments: 20 });
  faceGeo.translate(0, 0, -FACE_T / 2);
  const pos = faceGeo.attributes.position;
  const uv = faceGeo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + halfW) / (halfW * 2), (pos.getY(i) - y0) / (y1 - y0));
  const faceMat = litMat({ map: paddleFaceTexture(), roughness: 0.85 });
  const coreMat = litMat({ color: 0x232325, roughness: 0.9 });
  // the edge guard: a band round the outline, standing a little proud of the face on both sides
  const RIM_T = 0.017;
  const rimShape = tracePaddle(new THREE.Shape(), -0.0035);
  rimShape.holes.push(tracePaddle(new THREE.Path(), 0.004));
  const rimGeo = new THREE.ExtrudeGeometry(rimShape, { depth: RIM_T, bevelEnabled: false, curveSegments: 20 });
  rimGeo.translate(0, 0, -RIM_T / 2);
  const rimMat = litMat({ color: 0xd6d9dd, roughness: 0.4, metalness: 0.25 });
  const grip = paddleGripTexture();
  grip.repeat.set(1, 1); // eight turns of the wrap down the handle
  return {
    faceGeo,
    faceMats: [faceMat, coreMat], // (an extrusion's two groups: the flat ends, then the wall)
    rimGeo,
    rimMat,
    gripGeo: new THREE.CylinderGeometry(0.0158, 0.0178, 0.112, 16),
    gripMat: litMat({ map: grip, roughness: 0.9 }),
    capGeo: new THREE.CylinderGeometry(0.0195, 0.0195, 0.009, 16),
    capMat: litMat({ color: 0xeeeeec, roughness: 0.8 }),
    collarGeo: new THREE.CylinderGeometry(0.0205, 0.019, 0.016, 16),
    collarMat: litMat({ color: 0x17181a, roughness: 0.6 }),
  };
}
function makePaddle(color, scale) {
  const P = paddleParts || (paddleParts = buildPaddleParts());
  const group = new THREE.Group();
  const add = (geo, mat, y = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.y = y;
    m.castShadow = true;
    group.add(m);
    return m;
  };
  add(P.faceGeo, P.faceMats);
  add(P.rimGeo, P.rimMat);
  // a grip is wider than it is deep, like the handle under it
  for (const m of [add(P.gripGeo, P.gripMat, 0.065), add(P.capGeo, P.capMat, 0.0045), add(P.collarGeo, P.collarMat, 0.126)]) m.scale.set(1.12, 1, 0.86);
  group.scale.setScalar(scale);
  scene.add(group);
  return group;
}

function makeAvatar(color, paddleScale) {
  const g = new THREE.Group();
  const shirt = litMat({ color, roughness: 0.6 });
  const skin = litMat({ color: 0xf0c49c, roughness: 0.8 });
  const dark = litMat({ color: 0x22313f, roughness: 0.8 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.4, 6, 14), shirt);
  torso.position.y = 1.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 20, 16), skin);
  head.position.y = 1.63;
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.12, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), shirt);
  cap.position.y = 1.65;
  const legL = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.62, 4, 8), dark);
  legL.position.set(-0.09, 0.42, 0);
  const legR = legL.clone();
  legR.position.x = 0.09;
  for (const m of [torso, head, cap, legL, legR]) m.castShadow = true;
  g.add(torso, head, cap, legL, legR);
  scene.add(g);
  const add = (m) => {
    m.castShadow = true;
    scene.add(m);
    return m;
  };
  // cylinders run from base (shoulder side) to tip (hand side)
  const limb = (rBase, rTip, mat) => add(new THREE.Mesh(new THREE.CylinderGeometry(rTip, rBase, 1, 10), mat));
  const joint = (r) => add(new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), skin));
  const arm = () => ({
    upper: limb(0.045, 0.038, skin),
    sleeve: limb(0.058, 0.052, shirt),
    fore: limb(0.037, 0.03, skin),
    elbow: joint(0.039),
    fist: joint(0.043),
  });
  return { group: g, head, cap, legs: [legL, legR], scale: 1, arm: arm(), off: arm(), paddle: makePaddle(color, paddleScale) };
}

function setLimb(mesh, a, b) {
  const len = a.distanceTo(b);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.scale.set(1, Math.max(0.01, len), 1);
  mesh.quaternion.setFromUnitVectors(UP, b.clone().sub(a).normalize());
}

const _mid = new THREE.Vector3();
function placeArm(parts, sh, el, hd) {
  setLimb(parts.upper, sh, el);
  setLimb(parts.sleeve, sh, _mid.copy(sh).lerp(el, 0.42));
  setLimb(parts.fore, el, hd);
  parts.elbow.position.copy(el);
  parts.fist.position.copy(hd);
}

// ---------------------------------------------------------------- ball
// Neon yellow plastic with 40 round holes, as an outdoor ball has them, and no print. The holes are cut
// out of the shell, and through them you see its inside, a darker yellow. Far off, where a hole is
// smaller than a pixel, the same holes painted on (the colour map's smaller copies) take over, so they
// fade out instead of flickering.
const BALL_HOLE = 6.2 * D2R; // a hole's radius, as an angle from the ball's centre (some 8 mm across)
const BALL_INSIDE = 0.965; // the inside of the shell, as a share of the radius (some 1.3 mm thick)
const ballTex = (() => {
  // rings of holes, evenly spread (none closer than 29 degrees): 1, 6, 8, 10, 8, 6, 1
  const rings = [[90, 1, 0], [59, 6, 0], [30, 8, 7.5], [0, 10, 0], [-30, 8, 0], [-59, 6, 7.5], [-90, 1, 0]];
  const holes = [];
  for (const [lat, n, off] of rings) {
    for (let i = 0; i < n; i++) {
      const a = (off + (360 * i) / n) * D2R;
      const b = lat * D2R;
      holes.push(new THREE.Vector3(Math.cos(b) * Math.cos(a), Math.sin(b), Math.cos(b) * Math.sin(a)));
    }
  }
  // turned so the map's top and bottom (where a sphere's map pinches) fall in the widest gaps
  const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(-0.9208, -0.2504, 0.2992).normalize(), new THREE.Vector3(0, 1, 0));
  for (const h of holes) h.applyQuaternion(turn);

  const W = gfx.cheap ? 256 : 512;
  const H = W / 2;
  const make = () => {
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');
    return { c, g, img: g.createImageData(W, H) };
  };
  const col = make();
  const alpha = make();
  const perTexel = Math.PI / H; // radians, along a meridian
  const RIM = 1.1 * D2R; // the shell darkens a little this close to a hole's edge
  for (let y = 0; y < H; y++) {
    const th = ((y + 0.5) / H) * Math.PI; // from the top, as THREE.SphereGeometry lays out its uv
    const cy = Math.cos(th);
    const r = Math.sin(th);
    for (let x = 0; x < W; x++) {
      const ph = ((x + 0.5) / W) * Math.PI * 2;
      const cx = -Math.cos(ph) * r;
      const cz = Math.sin(ph) * r;
      let near = -1; // the cosine of the angle to the nearest hole's centre
      for (const h of holes) near = Math.max(near, h.x * cx + h.y * cy + h.z * cz);
      const ang = Math.acos(Math.min(1, near));
      const solid = clamp(0.5 + (ang - BALL_HOLE) / perTexel, 0, 1); // a one-texel ramp across the edge
      const rim = 1 - 0.14 * clamp(1 - (ang - BALL_HOLE) / RIM, 0, 1);
      const grain = 1 + srand(-0.025, 0.025);
      const k = solid * rim * grain;
      // the shell, and (seen from far off) the darker inside where the holes are
      const R = 226 * k + 168 * (1 - solid);
      const G = 255 * k + 188 * (1 - solid);
      const B = 42 * k + 20 * (1 - solid);
      const i = (y * W + x) * 4;
      col.img.data.set([Math.min(255, R), Math.min(255, G), Math.min(255, B), 255], i);
      const a = Math.round(solid * 255);
      alpha.img.data.set([a, a, a, 255], i);
    }
  }
  col.g.putImageData(col.img, 0, 0);
  alpha.g.putImageData(alpha.img, 0, 0);
  const map = new THREE.CanvasTexture(col.c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  const cut = new THREE.CanvasTexture(alpha.c); // (an alpha map reads its green)
  cut.anisotropy = 4;
  return { map, cut };
})();
// Neon plastic glows a little (it turns light it doesn't reflect into yellow-green): its own colour,
// this much, on top of the light it gets. And it is left out of the tone mapping, which washes a bright
// yellow out toward cream: the screen shows it as vivid as the paint.
const BALL_EMISSIVE = 0xaaaaaa;
const ballLook = {
  shell: litMat({
    map: ballTex.map,
    alphaMap: ballTex.cut,
    alphaTest: 0.5,
    emissiveMap: ballTex.map,
    emissive: BALL_EMISSIVE,
    roughness: 0.75,
    toneMapped: false,
  }),
  // The inside, seen through the holes. The plastic lets light through, so each spot of it is lit as the
  // outside of that spot is (see makeBall), only less. Diffuse only, as a surface lit from behind has no
  // shine.
  inside: new THREE.MeshLambertMaterial({ color: 0xb4c620, emissive: 0x6a7c00, toneMapped: false }),
};
// a ball of radius r: the shell, with its inside showing through the holes. The inside casts the shadow
// (the shell's own would have the holes in it).
function makeBall(r, shell = ballLook.shell) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 32, 24), shell);
  // a sphere turned inside out (its faces wound the other way round, so it is seen from within), with
  // its normals left pointing out
  const geo = new THREE.SphereGeometry(r * BALL_INSIDE, 20, 14);
  const idx = geo.index.array;
  for (let i = 0; i < idx.length; i += 3) [idx[i + 1], idx[i + 2]] = [idx[i + 2], idx[i + 1]];
  const inside = new THREE.Mesh(geo, ballLook.inside);
  inside.castShadow = true;
  m.add(inside);
  return m;
}
const ballMesh = makeBall(BALL_R, ballLook.shell.clone()); // (its own: it glows, see updateGuide)
scene.add(ballMesh);
// It turns as it flies, so the holes show it spinning: topspin on a drive, backspin on a soft ball (a
// dink, a drop). Slower than a real one spins: turning more than half the gap between two holes from one
// frame to the next, it would seem to turn backwards.
const BALL_SPIN_MAX = 7; // rad/s
const ballSpin = new THREE.Vector3();
const _spinTo = new THREE.Vector3();
const _spinQ = new THREE.Quaternion();
function spinBall(dt) {
  if (ball.state === 'live' || ball.state === 'dead') {
    const h = Math.hypot(ball.vx, ball.vz);
    const rolling = ball.y < BALL_R + 0.01 && Math.abs(ball.vy) < 0.3;
    const rate = Math.min(BALL_SPIN_MAX, rolling ? h / BALL_R : h * 0.45) * (h < 8 && !rolling ? -1 : 1);
    // about the level line across its path (up x velocity: the way a ball rolling along turns)
    if (h > 0.05) _spinTo.set(ball.vz, 0, -ball.vx).multiplyScalar(rate / h);
    else _spinTo.set(0, 0, 0);
  } else _spinTo.set(0, 0.6, 0); // held for a serve: it turns slowly in the hand
  ballSpin.lerp(_spinTo, 1 - Math.exp(-dt / 0.06));
  const w = ballSpin.length();
  if (w < 1e-3) return;
  _spinQ.setFromAxisAngle(_spinTo.copy(ballSpin).divideScalar(w), w * dt);
  ballMesh.quaternion.premultiply(_spinQ).normalize();
}

const TRAIL_N = 14;
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(TRAIL_N * 3), 3));
const TRAIL_COLOR = 0xf6ffb0; // orange after a smash
const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: TRAIL_COLOR, transparent: true, opacity: 0.55 }));
trail.frustumCulled = false;
scene.add(trail);

const marker = new THREE.Mesh(
  new THREE.RingGeometry(0.11, 0.16, 32),
  new THREE.MeshBasicMaterial({ color: 0xffee55, transparent: true, opacity: 0.7, depthWrite: false })
);
marker.rotation.x = -Math.PI / 2;
marker.position.y = 0.016;
marker.visible = false;
scene.add(marker);

// ---------------------------------------------------------------- painted-on shadows
// With no shadow map (Low, or after easing down) the ball would float, and its shadow is how you read
// depth in first person. Three soft discs on the court instead — under the ball and the two players —
// one draw call each and no second pass over the scene.
const blobs = new THREE.Group();
blobs.visible = false;
scene.add(blobs);
const blobTex = (() => {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(0,0,0,0.5)');
  grd.addColorStop(0.5, 'rgba(0,0,0,0.26)');
  grd.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
})();
function makeBlob(r) {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(r * 2, r * 2),
    new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false })
  );
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.015;
  blobs.add(m);
  return m;
}
const ballBlob = makeBlob(0.1);
const playerBlob = makeBlob(0.33);
const cpuBlob = makeBlob(0.33);
const machineBlob = makeBlob(0.5);

function updateBlobs() {
  if (!blobs.visible) return;
  // the ball's disc spreads and fades as it climbs, the way the real one did
  const h = Math.max(0, ballMesh.position.y);
  ballBlob.visible = ball.state !== 'hidden';
  ballBlob.position.set(ballMesh.position.x, 0.015, ballMesh.position.z);
  ballBlob.scale.setScalar(1 + h * 0.5);
  ballBlob.material.opacity = clamp(1 - h / 7, 0.12, 1);
  playerBlob.position.set(player.pos.x, 0.015, player.pos.z);
  cpuBlob.visible = cpu.avatar.group.visible;
  cpuBlob.position.set(cpu.pos.x, 0.015, cpu.pos.z);
  machineBlob.visible = machine.group.visible;
  machineBlob.position.set(machine.pos.x, 0.015, machine.pos.z);
}

// ---------------------------------------------------------------- applying the quality
const _lean = new WeakMap(); // a physically based material -> its Lambert stand-in
const _rich = new WeakMap(); // and back again
function leanMaterial(m) {
  if (!m || !m.isMeshStandardMaterial) return m;
  let n = _lean.get(m);
  if (!n) {
    n = new THREE.MeshLambertMaterial({
      color: m.color,
      map: m.map,
      alphaMap: m.alphaMap,
      emissiveMap: m.emissiveMap,
      emissive: m.emissive,
      toneMapped: m.toneMapped,
      transparent: m.transparent,
      opacity: m.opacity,
      side: m.side,
      alphaTest: m.alphaTest,
      depthWrite: m.depthWrite,
      flatShading: m.flatShading,
      wireframe: m.wireframe,
      fog: m.fog,
    });
    _lean.set(m, n);
    _rich.set(n, m);
  }
  return n;
}
// Changing the tier mid-match swaps the materials where they stand, so nothing reloads and the phone
// stays connected. Multisampling is the one exception: it is fixed when the WebGL context is made, so
// that part of a change only lands on the next load.
function applyMaterials() {
  fadeOwnPaddle(false); // (your paddle solid first: its see-through copies are made from what it has)
  const swap = (m) => (gfx.cheap ? leanMaterial(m) : _rich.get(m) || m);
  (function walk(o) {
    if (o.userData.ownMaterials) return; // the venue's pieces: made again for the tier (see applyVenue)
    if (o.material) o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
    for (const c of o.children) walk(c);
  })(scene);
  applyVenue();
}

let frameMin = 0; // ms between drawings when the rate is capped (0 = draw every frame offered)
let paceBudget = 24; // ms over which a drawing counts as slow
const pace = { n: 0, slow: 0, bad: 0, until: 0, from: 0 }; // the window watchPace() is judging
// What the tier and the live step add up to. Called at startup, on resize, and when either changes.
function applyGfx(first) {
  const L = GFX_LADDER[gfxStep];
  const w = window.innerWidth;
  const h = window.innerHeight;
  // the tightest of three limits — the screen's own ratio, the tier's cap and the tier's pixel
  // budget — and then the live step's share of that (High has no budget, so this is its only lever)
  const budget = Math.sqrt(gfx.maxPixels / Math.max(1, w * h));
  const ratio = clamp(Math.min(window.devicePixelRatio, gfx.dprCap, budget) * L.scale, 0.3, 2);
  renderer.setPixelRatio(ratio);
  renderer.setSize(w, h);
  gfxNote = `${Math.round(w * ratio)}×${Math.round(h * ratio)}`;

  const shadows = gfx.shadow > 0 && L.shadows;
  if (renderer.shadowMap.enabled !== shadows) {
    renderer.shadowMap.enabled = shadows;
    // three.js keeps a compiled shader per material: they have to be rebuilt without the shadow in it
    scene.traverse((o) => {
      for (const m of o.material ? [].concat(o.material) : []) m.needsUpdate = true;
    });
  }
  sun.castShadow = shadows;
  renderer.shadowMap.autoUpdate = shadows && gfx.shadowEvery <= 1;
  if (shadows) renderer.shadowMap.needsUpdate = true; // draw it once now, whatever the cadence is
  blobs.visible = !shadows;

  const cap = L.fps || gfx.fpsCap;
  frameMin = cap ? 1000 / cap - 1.5 : 0;
  paceBudget = (cap ? 1000 / cap : 1000 / 60) * 1.45;
  document.documentElement.dataset.gfx = gfx.id;
  document.documentElement.classList.toggle('lean', gfx.cheap || !shadows); // (the page goes without its shadows)
  if (first) pace.until = performance.now() + 3000; // let the shaders compile before judging anything
}

// Frames the screen cannot deliver are worse than a simpler picture, so watch what they really cost
// and ease down a step when a run of them is too slow. Two bad runs in a row are needed, so one
// hiccup — a shader compiling, the phone reconnecting — does not count.
function watchPace(ms, now) {
  if (gfxStep >= GFX_LADDER.length - 1 || now < pace.until) return;
  // A gap this long is not a slow frame, it is a stall: another tab in front (where the browser all
  // but stops us), a tab just brought back, a long pause somewhere. Forget the window rather than
  // take the blame for it — a screen that really manages less than one frame a second is past saving.
  if (document.hidden || ms > 1000) {
    pace.n = pace.slow = 0;
    return;
  }
  if (!pace.n) pace.from = now;
  pace.n++;
  if (ms > paceBudget) pace.slow++;
  // judge by the clock, not by a count of frames: on a screen managing ten a second, waiting for
  // ninety of them would leave it struggling for the best part of a minute
  if (now - pace.from < 1500 || pace.n < 12) return;
  const share = pace.slow / pace.n;
  pace.n = pace.slow = 0;
  if (share < 0.35) {
    pace.bad = 0;
    return;
  }
  // the first step waits for a second bad spell, in case the first was a hiccup; after that the
  // device has shown what it is, so each further step goes on one
  if (++pace.bad < (gfxStep ? 1 : 2)) return;
  pace.bad = 0;
  gfxStep++;
  applyGfx();
  pace.until = now + 2000; // let it settle before judging again
}

// graphics quality: Low .. High (see GFX_TIERS). Q on the monitor, or Graphics on the phone.
function setGfx(t) {
  if (!t) return;
  gfx = t;
  gfxStep = 0;
  localStorage.setItem(GFX_KEY, t.id);
  applyMaterials();
  applyGfx();
  syncOptions();
  echo(`Graphics: ${t.name}`, t.id === 'low' ? 'Fewer pixels and no shadows, for a TV' : '');
  send({ t: 'gfx-state', gfx: t.id });
}
applyGfx(true);

// ---------------------------------------------------------------- hit guide (optional: G or the phone)
// A ring where your paddle should meet the ball (drawn on screen, see #guide), an outer ring that
// closes in on it as the moment to swing arrives, a countdown in seconds, and the ball glows once it
// is in reach. In the 3D scene: a stem down to the court and a ring on the ground under the spot.
const guide = { on: localStorage.getItem('pb-guide') !== 'off' };
const GUIDE_COLOR = 0x35e0ff;
const guideMat = (color, opacity) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
// a stem down to the court and a ring on the ground: depth is hard to judge in first person
const guideStem = new THREE.Line(
  new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0)]),
  new THREE.LineBasicMaterial({ color: GUIDE_COLOR, transparent: true, opacity: 0.55, depthTest: false })
);
guideStem.renderOrder = 19;
guideStem.visible = false;
scene.add(guideStem);
const guideFoot = new THREE.Mesh(new THREE.RingGeometry(0.1, 0.14, 32), guideMat(GUIDE_COLOR, 0.55));
guideFoot.rotation.x = -Math.PI / 2;
guideFoot.renderOrder = 19;
guideFoot.visible = false;
scene.add(guideFoot);

// calibration "reach sphere" + swept points
const reachSphere = new THREE.Mesh(
  new THREE.SphereGeometry(1, 28, 18),
  new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.08 })
);
reachSphere.visible = false;
scene.add(reachSphere);
const SWEEP_MAX = 900;
const sweepGeo = new THREE.BufferGeometry();
sweepGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(SWEEP_MAX * 3), 3));
sweepGeo.setDrawRange(0, 0);
const sweepPoints = new THREE.Points(sweepGeo, new THREE.PointsMaterial({ color: 0xff7a1a, size: 0.05 }));
sweepPoints.frustumCulled = false;
scene.add(sweepPoints);

// ---------------------------------------------------------------- arm model
// The phone tells us which way the paddle points and how far out the arm is (see reachIn), and the
// hand goes between pulled in to the chest and the arm straight out along the paddle (handEnds). For
// a phone without an accelerometer, and the CPU, how far out is inferred:
//   - paddle tilted up, even straight up -> elbow bends, hand in front of the chest (ready position)
//   - paddle tipped back past vertical  -> the arm goes up, paddle above the head (mouse: top of the screen)
//   - paddle pointing out -> arm partly extended
//   - out to the side / down -> full reach
//   - across the body     -> elbow bends and the hand crosses in front (backhand)
//   - swinging hard straightens the arm.
// The hand position comes from that, then the elbow is solved with two-bone IK.
// Everything here is in the body's own frame (facing -Z, +X = right), relative to the shoulder.
function makeRig(heightM, hand, armLen, paddleScale) {
  const s = heightM / 1.75;
  return {
    s,
    hand,
    upper: armLen * 0.47,
    fore: armLen * 0.53,
    reach: 0.24 * paddleScale, // hand -> paddle face centre
    shoulder: new THREE.Vector3(0.2 * hand * s, 1.42 * s, 0),
  };
}

// keep a point (relative to the shoulder) outside the torso, pushing it to the front
function keepOutOfTorso(p, rig) {
  const s = rig.s;
  const y = p.y + rig.shoulder.y;
  if (y < 0.7 * s || y > 1.55 * s) return;
  const tx = p.x + rig.shoulder.x;
  const R = 0.26 * s;
  const r = Math.hypot(tx, p.z);
  if (r >= R) return;
  let nx = r < 1e-4 ? 0 : tx / r;
  let nz = r < 1e-4 ? -1 : p.z / r;
  if (nz > 0) nz = -nz;
  const len = Math.hypot(nx, nz) || 1;
  nx /= len;
  nz /= len;
  p.x = nx * R - rig.shoulder.x;
  p.z = nz * R;
}

const _ikDir = new THREE.Vector3();
const _pole = new THREE.Vector3();
const _bend = new THREE.Vector3();
function solveElbow(handPos, rig, out) {
  const a = rig.upper;
  const b = rig.fore;
  const c = clamp(handPos.length(), Math.abs(a - b) + 1e-3, a + b - 1e-4);
  _ikDir.copy(handPos).normalize();
  handPos.copy(_ikDir).multiplyScalar(c);
  const cosA = clamp((a * a + c * c - b * b) / (2 * a * c), -1, 1);
  const along = a * cosA;
  const height = Math.sqrt(Math.max(0, a * a - along * along));
  // elbows point down, out to the side and a little back
  _pole.set(0.55 * rig.hand, -1, 0.3).normalize();
  _bend.copy(_pole).addScaledVector(_ikDir, -_pole.dot(_ikDir));
  if (_bend.lengthSq() < 1e-6) _bend.set(rig.hand, 0, 0).addScaledVector(_ikDir, -_ikDir.x * rig.hand);
  _bend.normalize();
  return out.copy(_ikDir).multiplyScalar(along).addScaledVector(_bend, height);
}

// The two ends of the hand's way in and out for a paddle pointing along d (relative to the shoulder):
// pulled in to the chest (`tuck`), nudged toward where the paddle points, and the arm straight out
// along the paddle (`ext`). Held upright (and not raised) the tucked hand sits a little lower, in front
// of the stomach. Reaching across the body goes in front of the chest, not through it. `measured`: the
// phone measures how far out the arm is, and pulled in means close to the chest. `overhead` (the guessed
// arm, see armPose) leans the straight arm a little forward, as you would to see it.
function handEnds(d, rig, measured, overhead, tuck, ext) {
  const s = rig.s;
  const pitch = Math.asin(clamp(d.y, -1, 1));
  const upright = smooth01((pitch - 50 * D2R) / (30 * D2R)) * (1 - overhead);
  // (pulled in level, the hand is at your chest; pointing down or upright, a little lower)
  if (measured) tuck.set(0.06 * rig.hand * s + d.x * 0.12 * s, (1.24 + 0.06 * d.y - 0.12 * upright) * s, -0.23 * s + d.z * 0.1 * s);
  else tuck.set(0.06 * rig.hand * s + d.x * 0.14 * s, (1.12 - 0.1 * upright) * s, -0.3 * s + d.z * 0.14 * s);
  tuck.sub(rig.shoulder);
  const acrossRaw = Math.max(0, -d.x * rig.hand);
  ext.set(d.x, d.y, d.z - acrossRaw * 1.2 - overhead * 0.4).normalize().multiplyScalar((rig.upper + rig.fore) * 0.97);
}

const _tuck = new THREE.Vector3();
const _ext = new THREE.Vector3();
// `k`: how far out the arm is, 0 (pulled in to the chest) .. 1 (straight), when it is known (the phone
// measures it, see reachIn). Without it the arm is guessed from where the paddle points. `off`: where
// the hand really is, from the model's place (body frame; see trackHand).
function armPose(d, rig, extend, out, lift = null, k = null, off = null) {
  let rho;
  let overhead = 0;
  if (k != null) rho = clamp(k, 0, 1);
  else {
    const pitch = Math.asin(clamp(d.y, -1, 1));
    const side = Math.atan2(d.x, -d.z) * rig.hand; // + toward the paddle-hand side
    // near vertical the side angle means nothing (tiny wobbles swing it round), so it fades out there
    const sideW = smooth01(Math.cos(pitch) / 0.5);
    // Overhead. A paddle held straight up in front of your stomach and one held above your head point
    // the same way, so for the phone the caller passes `lift` (paddle tipped back past vertical).
    // Without it (CPU): tilted on toward vertical (~60 deg+) reaches above the head.
    overhead = lift == null ? smooth01((pitch - 50 * D2R) / (25 * D2R)) : lift;
    // tilted up = ready position, hand tucked in front of the chest
    const tuck = smooth01((pitch - 5 * D2R) / (30 * D2R)) * (1 - overhead);
    const down = clamp(-pitch / (45 * D2R), 0, 1);
    const outward = clamp(side / (70 * D2R), 0, 1) * sideW;
    const across = clamp(-side / (70 * D2R), 0, 1) * sideW;
    rho = clamp(0.72 + 0.28 * Math.max(outward, down, overhead) - 0.6 * tuck - 0.25 * across * (1 - down) * (1 - overhead), 0.1, 1);
    rho += (1 - rho) * extend * 0.7;
  }
  handEnds(d, rig, k != null, overhead, _tuck, _ext);
  out.hand.copy(_tuck).lerp(_ext, rho);
  if (off) out.hand.add(off);
  keepOutOfTorso(out.hand, rig);
  solveElbow(out.hand, rig, out.elbow);
  keepOutOfTorso(out.elbow, rig);
  out.paddle.copy(out.hand).addScaledVector(d, rig.reach);
  out.rho = rho;
  return out;
}

// where the paddle face sits (relative to the standing shoulder) at the contact yaw, for a range of
// heights. `crouch`: the body bends its knees when the paddle points down (the player does, the CPU doesn't).
// `over`: the arm raised above the head (a smash straightens it), paddle from well up to tipped back.
// `measured`: the arm is drawn from how far out it really is (yours), so plan with it PLAN_EXTEND out,
// and straight for a smash.
function buildReachTable(rig, crouch = false, measured = false) {
  const table = { fore: [], back: [], over: [], foreTop: -Infinity, overTop: -Infinity };
  const pose = { elbow: new THREE.Vector3(), hand: new THREE.Vector3(), paddle: new THREE.Vector3(), rho: 0 };
  const d = new THREE.Vector3();
  for (const side of ['fore', 'back']) {
    const yaw = (side === 'fore' ? 1 : -1) * rig.hand * NEUTRAL_YAW;
    for (let i = 0; i <= 32; i++) {
      const pitch = (-85 + i * 3) * D2R;
      dirFromYawPitch(yaw, pitch, d);
      armPose(d, rig, PLAN_EXTEND, pose, null, measured ? PLAN_EXTEND : null);
      const p = pose.paddle.clone();
      if (crouch) p.y -= crouchFor(pitch) * CROUCH_DROP * rig.s;
      table[side].push(p);
    }
  }
  for (let i = 0; i <= 18; i++) {
    const pitch = 30 + i * 4; // 30 .. 102 deg
    dirFromYawPitch(rig.hand * 12 * D2R, pitch * D2R, d);
    // In a smash the arm stays up while the paddle whips forward, coming down a little as it goes
    // (see SWING_LIFT_RATE): about as far as it has by the time the paddle points this way.
    armPose(d, rig, 1, pose, pitch >= 90 ? 1 : Math.exp(-(90 - pitch) / 150), measured ? 1 : null);
    table.over.push(pose.paddle.clone());
  }
  table.foreTop = Math.max(...table.fore.map((p) => p.y));
  table.overTop = Math.max(...table.over.map((p) => p.y));
  return table;
}
function reachOffset(table, side, dy) {
  let best = table[side][0];
  let err = Infinity;
  for (const p of table[side]) {
    const e = Math.abs(p.y - dy);
    if (e < err) {
      err = e;
      best = p;
    }
  }
  return best;
}

// body frame -> world. The player faces -Z (no change); the CPU faces +Z (mirror x and z).
function toWorld(local, origin, mirror, out) {
  return out.set(mirror ? -local.x : local.x, local.y, mirror ? -local.z : local.z).add(origin);
}

let rigP = null;
let tableP = null;
let rigA = null;
let tableA = null;

// ---------------------------------------------------------------- controller (phone or mouse)
const ctrl = {
  source: 'none', // 'phone' | 'mouse' | 'none'
  heightM: 1.72,
  hand: 1, // 1 = right-handed, -1 = left-handed
  armLen: 0.69,
  armSource: 'height', // 'height' | 'measured'
  armMeasure: null, // { r, n } streamed by the phone during the sweep
  yawFix: new THREE.Quaternion(),
  gainYaw: 1,
  gainPitch: 1,
  qRaw: new THREE.Quaternion(),
  qSmooth: new THREE.Quaternion(),
  hasOrientation: false,
  lastO: 0, // performance.now() of the phone's last paddle reading
  phonePlaying: false, // the phone said it's on its play screen (Play tapped, or it reconnected there)
  gyroSpeed: 0, // rad/s from the phone
  gyroSeen: false, // the phone reports its rotation rate (some browsers send none)
  lift: 0, // 0 .. 1: phone paddle tipped back past vertical = arm raised overhead
  crouch: 0, // 0 .. 1: knees bent, from the paddle pointing down (reaches low balls)
  dir: new THREE.Vector3(0.3, -0.45, -0.84).normalize(), // paddle direction (world)
  qPaddle: new THREE.Quaternion(),
  normal: new THREE.Vector3(0, 0, -1), // paddle face normal
  swingSpeed: 0, // m/s, paddle head
  swingPeak: 0,
  swingAt: -Infinity, // clock time of the last swing (a swing counts for SWING_WINDOW after it)
  settle: -Infinity, // clock time until which nothing is a swing: the mouse has just become the paddle
  vel: new THREE.Vector3(), // paddle velocity relative to the body (smoothed)
  extend: 0.2, // 0 relaxed .. 1 arm straightened by a fast swing
  sweeping: false,
  sweep: null,
  // how the phone is turning (rad/s, in its own axes), from its last readings: carries the paddle ahead
  // to where the phone is now (see updateControl)
  omega: new THREE.Vector3(),
  spinAcc: 0, // rad/s^2: how fast that turning speeds up (+) or slows down (-)
  spinTs: 0, // the phone's clock (ms) at its last reading
  lastTs: -Infinity,
  oneWay: 0.02, // s: phone -> here, half the round trip the phone measures
  // how far out your arm is, 0 (phone pulled in to your chest) .. 1 (arm straight), from the distance
  // the phone travels in and out (see reachIn)
  reach: 0.85,
  swingStraight: 0, // 0 .. 1: a swing straightening the arm past `reach`, for as long as it lasts
  reachLive: false, // the phone reports the distance it travels (one with an accelerometer)
  reachP: null, // its last report (metres, its own room's axes)
  reachSeg: null, // the movement it is measuring (it starts a new one each time it comes to rest)...
  reachSegK: 0.85, // ...the reach when that one began...
  reachVoid: false, // ...and whether it turned out to be a step (the body moved, not the arm)
  // Setting up, the big circles: none of the travel counts, from Start until the phone next comes to rest
  // after them. And how you held it when you tapped Start: { reach, off, tip } (see startSweep, handAtPlay)
  circling: false,
  atStart: null,
  reachOver: 0, // how far a move went past an end of the way in and out, kept for a moment (see reachIn)
  handK: null, // the reach the arm is drawn with this frame (null: guessed from the paddle)
  // Where your hand really is (see trackHand): how far from the arm model's place, from what the phone
  // measured it travelled. In a swing, and until the phone next comes to rest after one, the phone
  // can't measure, and the hand is the model's; as the swing relaxes, it goes back to where you held it
  // before (restOff).
  handOff: new THREE.Vector3(), // body frame, metres
  handFree: false, // the hand follows the phone's measured travel (between swings)
  restOff: new THREE.Vector3(),
  swingSeg: null, // the phone's movement a swing was in: nothing it measures in that one counts
  travel: new THREE.Vector3(), // measured travel across the way in and out, since the last frame...
  travelN: 0, // ...in this many readings
  // This movement of the phone (rest to rest): where the hand was when it began (a step or a swing puts
  // it back), where the phone was (its count, in its own room, z up: a step comes back to the same
  // height), and how much of the travel it measured the hand couldn't follow, being already as far out
  // (or in) as an arm goes (body frame). See judgeStep.
  segOff: new THREE.Vector3(),
  segP: new THREE.Vector3(),
  segLost: new THREE.Vector3(),
  reachTs: 0, // the phone's clock at its last report (ms)...
  reachSpeed: 0, // ...and how fast its count is going (m/s, smoothed)
  stepAsk: null, // a step the phone felt in it: { sg, d, n (step messages to take), ok }
  dirPrev: null, // the paddle's direction last frame
};
const heightArm = (h) => 0.44 * h - 0.07; // shoulder-to-grip is roughly 44% of height minus the hand

function rebuildPlayerRig() {
  rigP = makeRig(ctrl.heightM, ctrl.hand, ctrl.armLen, PLAYER_PADDLE_SCALE);
  tableP = buildReachTable(rigP, true, true);
  if (vsPeer()) peerSend(helloMsg()); // the other desktop draws us with our height and hand
}

function setPlayerHeight(cm) {
  ctrl.heightM = clamp(cm, 110, 220) / 100;
  ctrl.armLen = heightArm(ctrl.heightM);
  ctrl.armSource = 'height';
  player.avatar.scale = ctrl.heightM / 1.75;
  player.avatar.group.scale.setScalar(player.avatar.scale);
  rebuildPlayerRig();
}

// deviceorientation (alpha, beta, gamma) -> device-to-world quaternion, world Y up.
const _euler = new THREE.Euler();
const _q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));
function deviceQuat(a, b, g, out) {
  _euler.set(b * D2R, a * D2R, -g * D2R, 'YXZ');
  return out.setFromEuler(_euler).multiply(_q1);
}

// "Point the top of the phone at the screen": find the yaw that turns that heading into -Z (toward the net).
function calibrateCenter() {
  if (!ctrl.hasOrientation) return;
  const fwd = AXIS_Y.clone().applyQuaternion(ctrl.qRaw);
  const heading = Math.atan2(fwd.x, fwd.z);
  ctrl.yawFix.setFromAxisAngle(AXIS_Y, Math.PI - heading);
  ctrl.qSmooth.copy(ctrl.yawFix).multiply(ctrl.qRaw);
  // the arm straight out, pointing at the screen, is exactly where the model puts it
  ctrl.handOff.set(0, 0, 0);
  ctrl.dirPrev = null; // (the paddle jumped round with the new forward: that's not a turn of yours)
}

function basisQuat(dir, normalHint, out) {
  // y axis = dir, z axis = face normal (as close to normalHint as possible)
  const y = dir.clone().normalize();
  let z = normalHint.clone().sub(y.clone().multiplyScalar(normalHint.dot(y)));
  if (z.lengthSq() < 1e-4) z = new THREE.Vector3(0, 1, 0).sub(y.clone().multiplyScalar(y.y));
  z.normalize();
  const x = new THREE.Vector3().crossVectors(y, z);
  return out.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

const mouse = { x: 0.35, y: 0.3 };
window.addEventListener('pointermove', (e) => {
  if (e.target instanceof Element && e.target.closest('.hudBtn, .side-panel')) return; // (on its way to a button: not a swing)
  mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
  mouse.y = (e.clientY / window.innerHeight) * 2 - 1;
});

// The arm goes up quickly and comes down quickly, except during a fast swing: a smash whips the paddle
// forward with the arm still up, and it comes down after.
const SWING_LIFT_RATE = 3;
function easeLift(target, dt) {
  const rate = target < ctrl.lift && ctrl.swingSpeed >= SWING_MIN ? SWING_LIFT_RATE : 8;
  ctrl.lift += (target - ctrl.lift) * (1 - Math.exp(-dt * rate));
}

const PHONE_FOLLOW = 150; // 1/s: how fast the paddle closes on the phone's latest reading (~92% a frame at 60 fps)
const PREDICT_MAX = 0.08; // s: the most the paddle is carried ahead of the phone's last reading...
const PREDICT_TURN = 0.9; // rad: ...and at most this far round (~50 deg)
const SENSOR_LAG = 0.01; // s: the phone's own sensors, before a reading is even sent
// deg/s: turning faster than this is a swing (as the phone has it). It straightens the arm while it lasts
// (mid-swing the phone can't measure how far it goes), and the arm comes back to where you held it after.
// Slower than this is your hand moving the phone, and the phone measures it: pulling it in to your chest
// quickly tips it up at 300-450 deg/s, and a dink's push is measured as it goes.
const REACH_SWING = 500;
const SWING_STRAIGHT = 300; // deg/s past REACH_SWING: the arm is straight
const _rawDir = new THREE.Vector3();
const _qa = new THREE.Quaternion();
const _qp = new THREE.Quaternion();
const _axis = new THREE.Vector3();
function updateControl(dt) {
  if (ctrl.source === 'phone' && ctrl.hasOrientation) {
    const target = _qa.copy(ctrl.yawFix).multiply(ctrl.qRaw);
    // Where the phone is now, not where it was: the last reading carried on as the phone was turning,
    // for as long as it took to get here, and the smoothing below takes to catch up. (A sudden stop
    // overshoots by that much, for that long.)
    const age = (performance.now() - ctrl.lastO) / 1000;
    const w = ctrl.omega.length();
    if (w > 0.05 && age < 0.15) {
      const ahead = Math.min(PREDICT_MAX, age + ctrl.oneWay + SENSOR_LAG + 1 / PHONE_FOLLOW);
      // slowing down, it gets less far (never back the other way): no big overshoot at a stop
      const slow = Math.min(0, ctrl.spinAcc);
      const turn = clamp(w * ahead + 0.5 * slow * ahead * ahead, 0, Math.min(w * ahead, PREDICT_TURN));
      target.multiply(_qp.setFromAxisAngle(_axis.copy(ctrl.omega).divideScalar(w), turn));
    }
    // the paddle turns exactly as the phone does: only enough smoothing to hide a late or lost reading
    ctrl.qSmooth.slerp(target, 1 - Math.exp(-dt * PHONE_FOLLOW));
    // A swing straightens the arm (quickly), and it relaxes back after: the measured reach (where you
    // hold it between swings) is left as it was, so the arm doesn't stay straight once you've swung.
    // (The big circles of the setup are one long swing: see startSweep.)
    const straight = ctrl.circling ? 1 : clamp((ctrl.gyroSpeed / D2R - REACH_SWING) / SWING_STRAIGHT, 0, 1);
    ctrl.swingStraight += (straight - ctrl.swingStraight) * (1 - Math.exp(-dt * (straight > ctrl.swingStraight ? 18 : 5)));
    _rawDir.copy(AXIS_Y).applyQuaternion(ctrl.qSmooth);
    const yaw = Math.atan2(_rawDir.x, -_rawDir.z);
    const pitch = Math.asin(clamp(_rawDir.y, -1, 1));
    if (ctrl.sweeping) recordSweep(yaw, pitch);
    // Arm raised overhead: the paddle tipped back past vertical (top leaning toward you, as when you
    // cock it behind your head). Held straight up it stays in front of you, the ready position.
    const liftTarget = smooth01((_rawDir.z - 0.12) / 0.28) * smooth01((_rawDir.y - 0.55) / 0.3);
    easeLift(liftTarget, dt);
    // one to one: no stretching of the angles and no limits, the paddle is the phone
    ctrl.dir.copy(_rawDir).normalize();
    ctrl.qPaddle.copy(ctrl.qSmooth);
    ctrl.normal.copy(AXIS_Z).applyQuaternion(ctrl.qPaddle);
  } else if (ctrl.source === 'mouse') {
    const yaw = mouse.x * 115 * D2R;
    const pitch = (-mouse.y * 80 + 5) * D2R; // bottom of the screen = low, top = straight up (overhead)
    easeLift(smooth01((pitch - 50 * D2R) / (25 * D2R)), dt); // the top of the screen raises the arm
    dirFromYawPitch(yaw, pitch, ctrl.dir);
    basisQuat(ctrl.dir, new THREE.Vector3(0, 0.15, -1), ctrl.qPaddle);
    ctrl.normal.copy(AXIS_Z).applyQuaternion(ctrl.qPaddle);
  }
}

// A paddle reading from the phone: which way it points (a quaternion, from its own sensors; an older
// phone page sends the three angles), when (its own clock), how fast it turns, and how far it has
// travelled. A reading that arrives after a newer one is no use (the direct link doesn't keep order).
const _qIn = new THREE.Quaternion();
const _qPrev = new THREE.Quaternion();
const _qd = new THREE.Quaternion();
const _spin = new THREE.Vector3();
function phoneReading(m) {
  const now = performance.now();
  const ts = Number.isFinite(m.ts) ? m.ts : now;
  if (Number.isFinite(m.ts)) {
    if (ts <= ctrl.lastTs && ts > ctrl.lastTs - 3000) return false;
    if (ts < ctrl.lastTs) resetPhoneTrack(); // its clock went back: a new phone page
    ctrl.lastTs = ts;
  }
  _qPrev.copy(ctrl.qRaw);
  const q = m.q;
  if (Array.isArray(q) && q.length === 4 && q.every(Number.isFinite) && Math.hypot(...q) > 0.5) {
    // the phone's room has z up; ours has y up (_q1 turns one into the other, as in deviceQuat)
    ctrl.qRaw.copy(_q1).multiply(_qIn.set(q[0], q[1], q[2], q[3]).normalize());
  } else deviceQuat(m.a || 0, m.b || 0, m.g || 0, ctrl.qRaw);
  // how fast, and which way, it turned since its last reading (in its own axes)
  const dt = (ts - ctrl.spinTs) / 1000;
  if (ctrl.hasOrientation && ctrl.spinTs && dt > 0.002 && dt < 0.1) {
    _qd.copy(_qPrev).invert().multiply(ctrl.qRaw);
    if (_qd.w < 0) _qd.set(-_qd.x, -_qd.y, -_qd.z, -_qd.w); // the short way round
    const s = Math.hypot(_qd.x, _qd.y, _qd.z);
    if (s > 1e-7) _spin.set(_qd.x, _qd.y, _qd.z).multiplyScalar((2 * Math.atan2(s, _qd.w)) / s / dt);
    else _spin.set(0, 0, 0);
    if (_spin.length() < 60) {
      const was = ctrl.omega.length();
      ctrl.omega.lerp(_spin, 0.8); // (a little smoothing: no more, or it overshoots a stop)
      // how fast that is changing: a swing slowing to a stop is carried ahead less (see updateControl)
      ctrl.spinAcc += ((ctrl.omega.length() - was) / dt - ctrl.spinAcc) * 0.6;
    }
  } else {
    ctrl.omega.set(0, 0, 0);
    ctrl.spinAcc = 0;
  }
  ctrl.spinTs = ts;
  reachIn(m);
  return true;
}

// a new phone page, or the phone came back: its distance count starts again
function resetPhoneTrack() {
  ctrl.reachP = null;
  ctrl.reachLive = false;
  ctrl.spinTs = 0;
  ctrl.omega.set(0, 0, 0);
  ctrl.spinAcc = 0;
  ctrl.reachOver = 0;
  ctrl.swingStraight = 0;
  ctrl.handOff.set(0, 0, 0);
  ctrl.handFree = false;
  ctrl.restOff.set(0, 0, 0);
  ctrl.reachTs = 0;
  ctrl.reachSpeed = 0;
  ctrl.swingSeg = null;
  ctrl.travel.set(0, 0, 0);
  ctrl.travelN = 0;
  ctrl.segOff.set(0, 0, 0);
  ctrl.segLost.set(0, 0, 0);
  ctrl.stepAsk = null;
  ctrl.dirPrev = null;
  ctrl.circling = false;
  ctrl.atStart = null;
}

// How far out your arm is. The phone counts the distance it travels (in its own room: see phone.js),
// and only travel along the hand's way in and out counts: for the way the paddle points now, from
// pulled in to the chest to the arm straight out along it (handEnds). Pulling in to the chest is 0,
// the arm straight is 1, and it can't go past either, which keeps the count honest: push all the way
// out (or pull all the way in) and any drift is gone.
const _rp = new THREE.Vector3();
const _rd = new THREE.Vector3();
const _rT = new THREE.Vector3();
const _rE = new THREE.Vector3();
const _rDir = new THREE.Vector3();
const _rQ = new THREE.Quaternion();
function reachIn(m) {
  const p = m.p;
  if (!Array.isArray(p) || p.length !== 3 || !p.every(Number.isFinite)) return;
  _rp.set(p[0], p[1], p[2]).multiplyScalar(0.001); // mm -> m
  if (!ctrl.reachP) {
    ctrl.reachP = _rp.clone();
    ctrl.reachLive = true;
    ctrl.reachSeg = m.sg;
    ctrl.reachSegK = ctrl.reach;
    ctrl.reachVoid = false;
    ctrl.segP.copy(_rp);
    return;
  }
  _rd.subVectors(_rp, ctrl.reachP);
  const ts = Number.isFinite(m.ts) ? m.ts : performance.now();
  const dts = (ts - ctrl.reachTs) / 1000;
  ctrl.reachTs = ts;
  if (dts > 0.002 && dts < 0.2) ctrl.reachSpeed += (_rd.length() / dts - ctrl.reachSpeed) * 0.3;
  if (m.sg !== ctrl.reachSeg) {
    if (ctrl.circling && !ctrl.sweeping) armStraight(); // the circles are over, and it has been at rest since: it counts again
    ctrl.reachSeg = m.sg;
    ctrl.reachSegK = ctrl.reach;
    ctrl.reachVoid = false;
    ctrl.segOff.copy(ctrl.handOff);
    ctrl.segP.copy(ctrl.reachP);
    ctrl.segLost.set(0, 0, 0);
    ctrl.handFree = true; // a new movement, from rest: the phone measures all of it
  }
  ctrl.reachP.copy(_rp);
  if (ctrl.circling) {
    ctrl.swingSeg = m.sg;
    ctrl.handFree = false;
    return;
  }
  // A swing: the phone turns too fast to add up its travel, and as it slows it would start again from
  // standing still while it is still moving, so the slowing down would read as a move back the other
  // way. Nothing more in this movement counts (a newer phone page stops adding up itself): the next
  // one starts from rest, its speed known. The phone says so too (`sw`, also for a knock), and then
  // what it had counted in this movement before the swing goes as well: a backswing goes round the
  // shoulder, and some of that would read as in or out. The arm and hand go back to how they were
  // before the movement (a swing straightens the arm while it lasts, see updateControl): most swings
  // end back where they began.
  if (num(m.w) > REACH_SWING || m.sw) {
    if (m.sw) {
      ctrl.reach = ctrl.reachSegK;
      ctrl.reachOver = 0;
      ctrl.restOff.copy(ctrl.segOff);
    } else if (ctrl.swingSeg !== m.sg) ctrl.restOff.set(0, 0, 0);
    ctrl.swingSeg = m.sg;
    ctrl.handFree = false;
  }
  // That movement felt like a step to the phone (the phone says which way, `sd`). Pulling it in to your
  // chest or pushing it out feels much the same, so it is judged from how far the hand could follow
  // (judgeStep), and the movement counts as your arm's until then. (An older phone page doesn't say
  // which way: then the phone's word goes, as it used to.)
  if (m.sx != null && m.sx === m.sg) {
    if (Number.isFinite(m.sd)) feltStep(m.sg, Math.sign(m.sd), 0);
    else if (!ctrl.reachVoid) {
      ctrl.reach = ctrl.reachSegK;
      ctrl.reachOver = 0;
      ctrl.handOff.copy(ctrl.segOff);
      ctrl.reachVoid = true;
    }
  }
  if (ctrl.reachVoid || m.sg === ctrl.swingSeg || _rd.lengthSq() > 1) return; // (a metre in one reading is a glitch)
  // the phone's room (z up) -> ours (y up), then turned to face the court as the paddle is
  _rd.set(_rd.x, _rd.z, -_rd.y).applyQuaternion(ctrl.yawFix);
  // The way in and out, for the way the paddle pointed when the phone measured this: on screen it is
  // a little ahead (see updateControl), and a quick turn (a backswing, a flick) would put part of a
  // move round the shoulder into in and out.
  _rDir.copy(AXIS_Y).applyQuaternion(_rQ.copy(ctrl.yawFix).multiply(ctrl.qRaw));
  handEnds(_rDir, rigP, true, 0, _rT, _rE);
  _rE.sub(_rT);
  const len = Math.max(0.1, _rE.length());
  _rE.normalize(); // the way out, from pulled in to the arm straight
  const ds = _rd.dot(_rE); // metres out (+) or in (-)
  // Past an end (pulled all the way in, or the arm straight) it can't go, but what went past is kept
  // for a moment: a move back uses that up first. Otherwise a move sideways with the arm straight (its
  // way out leans a little sideways) would lose its part along that way going, and keep it coming back.
  const kWas = ctrl.reach;
  const kRaw = ctrl.reach + ctrl.reachOver + ds / (len * REACH_SCALE);
  ctrl.reach = clamp(kRaw, 0, 1);
  // (only a little: drift piled up past an end would eat the next real pull in or push out)
  ctrl.reachOver = clamp(kRaw - ctrl.reach, -REACH_OVER_MAX, REACH_OVER_MAX);
  // The rest of it, across that way (sideways, up and down), and what the reach couldn't take at an
  // end: the hand goes there too (see trackHand). With the arm straight out, a move to the side leans
  // a little along that way (it starts at the chest): all of the move still shows.
  _rd.addScaledVector(_rE, -(ctrl.reach - kWas) * len * REACH_SCALE);
  ctrl.travel.add(_rd);
  ctrl.travelN++;
}

// Steps. The phone feels a step as the phone travelling 30 cm or more forward or back with the bump of a
// foot landing in it, but pulling it in to your chest or pushing it out to the screen can feel much the
// same. A step leaves the phone as high as it was (your head bobs, and comes back), while your hand
// drops coming in to your chest and rises going out: a felt step that is level as the phone comes to a
// stop is your feet. And your arm can only take the phone so far: a felt step counts too once the
// phone has gone further than the hand could follow (as far out as an arm goes, or in to the chest),
// by STEP_PAST_ARM more. Until then, and if neither, the movement is your arm's.
const STEP_LEVEL = 0.05; // m (at 1.75 m tall): a step goes up or down less than this...
const STEP_SETTLED = 0.2; // m/s: ...when the phone first slows to this (later, its count drifts)
const STEP_PAST_ARM = 0.1; // m (at 1.75 m tall)
// sg: the phone's movement it was felt in, d: +1 toward the screen, -1 back, n: step messages for it
// (none, when the paddle stream said so first)
function feltStep(sg, d, n) {
  const a = ctrl.stepAsk;
  if (a && a.sg === sg) {
    if (a.ok) for (let i = 0; i < n; i++) stepCourt(a.d);
    else a.n += n;
    return;
  }
  ctrl.stepAsk = { sg, d, n, ok: false, level: null };
}
function judgeStep() {
  const a = ctrl.stepAsk;
  if (!a || a.ok) return;
  // that movement is over (or the arm isn't measured any more), and the hand followed it all: your arm
  if (a.sg !== ctrl.reachSeg || ctrl.handK == null) {
    ctrl.stepAsk = null;
    return;
  }
  if (a.level == null && ctrl.reachP && ctrl.reachSpeed < STEP_SETTLED) a.level = Math.abs(ctrl.reachP.z - ctrl.segP.z) < STEP_LEVEL * rigP.s;
  if (!a.level && -a.d * ctrl.segLost.z < STEP_PAST_ARM * rigP.s) return; // (body frame: -z is toward the screen)
  // your feet: the arm goes back to how it was before the movement, and the rest of it doesn't count
  a.ok = true;
  ctrl.reach = ctrl.reachSegK;
  ctrl.reachOver = 0;
  ctrl.handOff.copy(ctrl.segOff);
  ctrl.reachVoid = true;
  for (let i = 0; i < a.n; i++) stepCourt(a.d);
  a.n = 0;
}

// Where your hand is. The arm model (armPose) puts it where an arm holds a paddle pointing the way the
// phone does, as far out as the phone measured. That's right for a swing, which turns from the
// shoulder, but not for a turn of the wrist (the hand stays put) or a move without turning (the hand
// goes, the model's doesn't). So between swings, while the phone is measuring, the hand goes where the
// phone goes: each frame the model's own move for the turn is taken back, and the travel the phone
// measured put in its place (in and out is `reach`). What the phone adds up drifts a little with every
// move, so the hand is eased back toward the model's place as it travels (not over time: held still,
// the hand stays where it is, and the hand of a turned wrist would creep). In a swing, and until the
// phone comes to rest after one, the hand is the model's: every swing starts the count again.
const HAND_BACK = 3; // m: the hand eases back to the arm model's place by 63% for this much travel
const HAND_TO_MODEL = 0.12; // s: in a swing
const HAND_STRAY = 0.45; // m: the furthest the hand goes from the model's place (at 1.75 m tall)
const MEASURE_ROT = 35 * D2R; // rad/s: turning faster than this the phone is measuring (it can't be at rest)
const _handA = { elbow: new THREE.Vector3(), hand: new THREE.Vector3(), paddle: new THREE.Vector3(), rho: 0 };
const _handB = { elbow: new THREE.Vector3(), hand: new THREE.Vector3(), paddle: new THREE.Vector3(), rho: 0 };
const _handT = new THREE.Vector3();
const _handE = new THREE.Vector3();
const _handLost = new THREE.Vector3();
const REACH_OVER_TIME = 3; // s: what went past an end of the way in and out is let go in about this long
function trackHand(dt, k) {
  const off = ctrl.handOff;
  ctrl.reachOver *= Math.exp(-dt / REACH_OVER_TIME);
  const measuring = ctrl.travelN > 0 || ctrl.gyroSpeed > MEASURE_ROT;
  if (k == null) off.set(0, 0, 0);
  else if (ctrl.handFree && measuring) {
    if (ctrl.dirPrev) {
      armPose(ctrl.dirPrev, rigP, 0, _handA, null, k);
      armPose(ctrl.dir, rigP, 0, _handB, null, k);
      off.add(_handA.hand).sub(_handB.hand);
    }
    off.add(ctrl.travel).multiplyScalar(Math.exp(-ctrl.travel.length() / HAND_BACK));
  } else if (!ctrl.handFree) {
    // the model's place while a swing straightens the arm, and back to where you held it as it relaxes
    off.lerp(_handT.copy(ctrl.restOff).multiplyScalar(1 - ctrl.swingStraight), 1 - Math.exp(-dt / HAND_TO_MODEL));
  }
  ctrl.travel.set(0, 0, 0);
  ctrl.travelN = 0;
  _handLost.copy(off);
  const max = HAND_STRAY * rigP.s;
  if (off.lengthSq() > max * max) off.setLength(max);
  // A hand can't be further from the shoulder than the arm is long, or inside the chest: what the count
  // says past that is drift (or the body moved), and is let go, as the reach's own ends do.
  if (k != null && off.lengthSq() > 0) {
    handEnds(ctrl.dir, rigP, true, 0, _handT, _handE);
    _handT.lerp(_handE, clamp(k, 0, 1)); // the model's place
    _handE.copy(_handT).add(off);
    const arm = rigP.upper + rigP.fore;
    if (_handE.lengthSq() > arm * arm) _handE.setLength(arm);
    keepOutOfTorso(_handE, rigP);
    off.subVectors(_handE, _handT);
  }
  // what was let go there, this movement: the phone went further than a hand can (see judgeStep)
  if (ctrl.handFree) ctrl.segLost.add(_handLost.sub(off));
  judgeStep();
  if (!ctrl.dirPrev) ctrl.dirPrev = new THREE.Vector3();
  ctrl.dirPrev.copy(ctrl.dir);
}

// --- 360 reach sweep: record how far the player actually rotates, scale the game arm to match
const YAW_BINS = 8;
const PITCH_BINS = 4;
const SWEEP_TARGET = 24; // of 32 cells
const SWEEP_TITLE = 'Swing big circles.';
const SWEEP_TEXT = 'Arm straight: high, low, side to side.';
// You swing the circles with a straight arm, and they go on too long for the phone to keep count of where
// it is. So they are one long swing (see updateControl and reachIn): the arm is straight, and nothing the
// phone counts moves the hand, until it comes to rest after them. From there it counts again.
function startSweep() {
  ctrl.sweeping = ctrl.circling = true;
  ctrl.atStart = ctrl.reach > STILL_OUT ? TAPPING : { reach: ctrl.reach, off: ctrl.handOff.clone(), tip: ctrl.dir.y };
  ctrl.restOff.set(0, 0, 0);
  ctrl.armMeasure = null;
  ctrl.sweep = { yawMin: 0, yawMax: 0, pitchMin: 0, pitchMax: 0, cells: new Set(), lastPct: -1, n: 0 };
  sweepGeo.setDrawRange(0, 0);
}
function recordSweep(yaw, pitch) {
  const s = ctrl.sweep;
  s.yawMin = Math.min(s.yawMin, yaw);
  s.yawMax = Math.max(s.yawMax, yaw);
  s.pitchMin = Math.min(s.pitchMin, pitch);
  s.pitchMax = Math.max(s.pitchMax, pitch);
  const yb = Math.floor(((clamp(yaw / D2R, -119.9, 119.9) + 120) / 240) * YAW_BINS);
  const pb = Math.floor(((clamp(pitch / D2R, -69.9, 69.9) + 70) / 140) * PITCH_BINS);
  s.cells.add(yb * PITCH_BINS + pb);
  const pct = Math.min(1, s.cells.size / SWEEP_TARGET);
  if (Math.round(pct * 20) !== s.lastPct) {
    s.lastPct = Math.round(pct * 20);
    send({ t: 'sweep-progress', pct });
    setSetup(SWEEP_TITLE, SWEEP_TEXT, pct);
  }
  if (pct >= 1) finishSweep();
}
function addSweepPoint(p) {
  const s = ctrl.sweep;
  if (!s) return;
  const i = s.n % SWEEP_MAX;
  sweepGeo.attributes.position.setXYZ(i, p.x, p.y, p.z);
  sweepGeo.attributes.position.needsUpdate = true;
  s.n++;
  sweepGeo.setDrawRange(0, Math.min(s.n, SWEEP_MAX));
}
function finishSweep() {
  if (!ctrl.sweeping) return;
  ctrl.sweeping = false;
  const s = ctrl.sweep;
  // no circles (another screen's game, see quickSetup in phone.js): the count goes on
  if (s.cells.size < 2) {
    ctrl.circling = false;
    ctrl.atStart = null;
  }
  // the paddle follows the phone one to one, so a small sweep no longer stretches its angles
  ctrl.gainYaw = 1;
  ctrl.gainPitch = 1;
  // Arm length: measured from the sweep when the phone reported enough brisk motion
  // (centripetal acceleration / spin rate^2 = distance from the shoulder), otherwise from height.
  const fromHeight = heightArm(ctrl.heightM);
  const m = ctrl.armMeasure;
  let measured = null;
  if (m && m.n >= 40 && m.r > 0.3 && m.r < 1.1) {
    measured = m.r;
    ctrl.armLen = 0.3 * fromHeight + 0.7 * clamp(m.r, 0.8 * fromHeight, 1.25 * fromHeight);
    ctrl.armSource = 'measured';
  } else {
    ctrl.armLen = fromHeight;
    ctrl.armSource = 'height';
  }
  rebuildPlayerRig();
  const coverage = Math.min(1, s.cells.size / SWEEP_TARGET);
  send({ t: 'calib-done', gainYaw: ctrl.gainYaw, gainPitch: ctrl.gainPitch, armLen: ctrl.armLen, measured, coverage });
  setSetup('All set!', 'Tap <b>Play</b> on your phone.', null);
}

// The arm straight out along the paddle, whatever was counted before (and still is, if the movement that
// took it there turns out not to count)
function armStraight() {
  ctrl.circling = false;
  ctrl.reach = ctrl.reachSegK = 1;
  ctrl.reachOver = 0;
  ctrl.handOff.set(0, 0, 0);
  ctrl.segOff.set(0, 0, 0);
  ctrl.restOff.set(0, 0, 0);
}
// Play is tapped. Most bring the phone back in to see it, and if that was in one go with the last circle it
// wasn't counted, and the arm is still taken for straight. But then the phone is tipped up, the way it was
// for Start (more like that than pointing at the screen): so the hand is where it was then.
const STILL_OUT = 0.6; // of the way out, or more: taken for straight
// (Start tapped with the arm out: how most hold a phone to tap it, in front of them, a little below the chest)
const TAPPING = { reach: 0.15, off: new THREE.Vector3(0, -0.15, 0.04), tip: 0.55 };
function handAtPlay() {
  const s = ctrl.atStart;
  if (ctrl.circling) armStraight();
  ctrl.atStart = null;
  if (!s || ctrl.reach < STILL_OUT || ctrl.dir.y < s.tip / 2) return;
  ctrl.reach = ctrl.reachSegK = s.reach;
  ctrl.reachOver = 0;
  ctrl.handOff.copy(s.off);
  ctrl.segOff.copy(s.off);
  ctrl.restOff.copy(s.off);
  ctrl.settle = clock + 0.3; // (the paddle's jump there isn't a swing)
}

// ---------------------------------------------------------------- physics
function stepBall(b, dt, ev) {
  ev.bounce = false;
  ev.cross = false;
  ev.fence = false;
  ev.impact = 0; // m/s: how hard it hit the court or the fence (for its sound)
  const pz = b.z;
  b.vy -= G * dt;
  b.x += b.vx * dt;
  b.y += b.vy * dt;
  b.z += b.vz * dt;
  if (b.y < BALL_R && b.vy < 0) {
    ev.impact = -b.vy;
    b.y = BALL_R + (BALL_R - b.y) * BOUNCE_Y;
    b.vy = -b.vy * BOUNCE_Y;
    b.vx *= BOUNCE_XZ;
    b.vz *= BOUNCE_XZ;
    if (Math.abs(b.vy) < 0.25) b.vy = 0;
    ev.bounce = true;
  }
  // the fence round the court stops the ball (a smash kicks up and flies into it); above it, it goes over
  if (b.y < FENCE_H) {
    if (Math.abs(b.z) > FENCE_Z - BALL_R && b.z * b.vz > 0) {
      ev.impact = Math.max(ev.impact, Math.abs(b.vz));
      b.z = Math.sign(b.z) * (FENCE_Z - BALL_R);
      b.vz *= -0.2;
      b.vx *= 0.5;
      ev.fence = true;
    }
    if (Math.abs(b.x) > FENCE_X - BALL_R && b.x * b.vx > 0) {
      ev.impact = Math.max(ev.impact, Math.abs(b.vx));
      b.x = Math.sign(b.x) * (FENCE_X - BALL_R);
      b.vx *= -0.2;
      b.vz *= 0.5;
      ev.fence = true;
    }
  }
  if (pz > 0 !== b.z > 0) ev.cross = true;
  return ev;
}

// launch velocity for a high ball (a lob or a pop-up) that peaks at height `top` and lands at (tx, tz)
function solveLob(from, tx, tz, top) {
  const h = Math.max(top, from.y + 0.3);
  const vy = Math.sqrt(2 * G * (h - from.y));
  const t = vy / G + Math.sqrt((2 * (h - BALL_R)) / G);
  return { vx: (tx - from.x) / t, vy, vz: (tz - from.z) / t };
}

// A smash: hit down into the other court as fast as `hSpeed` goes, aimed short (it kicks up and away
// from them) and only as deep as it takes to clear the net. `shortZ` < 0: into the CPU's court (yours),
// > 0: into yours (the CPU's). null when the ball is too low to hit down on.
function solveSmash(from, tx, hSpeed, shortZ) {
  const dir = Math.sign(shortZ);
  for (let tz = shortZ; Math.abs(tz) <= HALF_L - 0.3; tz += 0.25 * dir) {
    const dx = tx - from.x;
    const dz = tz - from.z;
    const t = Math.hypot(dx, dz) / hSpeed;
    const vx = dx / t;
    const vz = dz / t;
    const vy = (BALL_R - from.y + 0.5 * G * t * t) / t;
    const tn = -from.z / vz;
    const yn = from.y + vy * tn - 0.5 * G * tn * tn;
    // clear the net with room to spare: the rules check the ball one physics step past the net, and a
    // smash drops a few centimetres in a step
    const spare = 0.06 + Math.abs(vy - G * tn) * DT;
    if (vy < 1 && yn > netHeightAt(from.x + vx * tn) + BALL_R + spare) return { vx, vy, vz };
  }
  return null;
}

// launch velocity that lands at (tx, tz) with the given horizontal speed, raised until it clears the net
function solveShot(from, tx, tz, hSpeed) {
  let sp = hSpeed;
  const dx = tx - from.x;
  const dz = tz - from.z;
  const d = Math.max(0.3, Math.hypot(dx, dz));
  for (let i = 0; i < 40; i++) {
    const t = d / sp;
    const vx = dx / t;
    const vz = dz / t;
    const vy = (BALL_R - from.y + 0.5 * G * t * t) / t;
    if (from.z > 0 === tz > 0) return { vx, vy, vz }; // not crossing the net
    const tn = -from.z / vz;
    const yn = from.y + vy * tn - 0.5 * G * tn * tn;
    const xn = from.x + vx * tn;
    if (yn > netHeightAt(xn) + BALL_R + 0.08 || sp < 3) return { vx, vy, vz };
    sp *= 0.93;
  }
  return { vx: 0, vy: 5, vz: 0 };
}

// Find where the ball can best be hit on `side` after it bounces there: on the way down at a
// comfortable height, or on the rise when waiting for it would mean standing far behind the baseline.
const _ev = { bounce: false, cross: false, fence: false };
const DEEP_LIMIT = HALF_L + 2; // furthest behind the baseline we wait for a ball to come down
function predict(side, maxH, deepLimit = DEEP_LIMIT, riseMin = 0.4) {
  const b = { x: ball.x, y: ball.y, z: ball.z, vx: ball.vx, vy: ball.vy, vz: ball.vz };
  let bounces = 0;
  let landing = null;
  let rise = null;
  for (let i = 0; i < 720; i++) {
    stepBall(b, DT, _ev);
    const onSide = side === 'P' ? b.z > 0 : b.z < 0;
    if (_ev.bounce && onSide) {
      bounces++;
      if (!landing) landing = { x: b.x, z: b.z, t: (i + 1) * DT, out: !inBounds(b) || !!serveFault(b) };
      if (bounces >= 2) break;
    }
    if (onSide && bounces === 1) {
      if (!rise && b.vy > 0 && b.y >= riseMin) rise = { x: b.x, y: b.y, z: b.z, t: (i + 1) * DT };
      if (b.vy <= 0 && b.y <= maxH) {
        if (Math.abs(b.z) <= deepLimit || !rise) {
          return { contact: new THREE.Vector3(b.x, Math.max(0.25, b.y), b.z), t: (i + 1) * DT, landing };
        }
        break; // too deep: take it on the rise instead
      }
    }
  }
  if (rise) return { contact: new THREE.Vector3(rise.x, rise.y, rise.z), t: rise.t, landing };
  return { contact: null, landing };
}

const inBounds = (b) => Math.abs(b.x) <= HALF_W + BALL_R && Math.abs(b.z) <= HALF_L + BALL_R;

// A serve goes to the box diagonally across from the server, who stands on their right at an even score
// and on their left at an odd one. This is which side of the court that box is on: -1 or 1, as x.
function serveBox() {
  const even = (match.server === 'P' ? match.you : match.cpu) % 2 === 0;
  return (match.server === 'P') === even ? -1 : 1;
}
// What's wrong with a serve that came down in the court at b, or null. The kitchen's line counts as the
// kitchen, the box's other lines are good. (The ball machine's balls aren't serves.)
function serveFault(b) {
  if (train.on || rally.hits !== 1) return null;
  if (Math.abs(b.z) <= KITCHEN + LINE / 2) return 'Serve in the kitchen';
  return b.x * serveBox() < -BALL_R ? 'Serve in the wrong box' : null;
}

// ---------------------------------------------------------------- game state
// drop: how far bent knees have lowered the body (m), set each frame by drawBody
// stance: where you wait between shots, an index into STANCES (steps move you)
// spot: where this point put you, to serve or to take their serve
const player = { pos: new THREE.Vector3(0, 0, 5.8), vel: new THREE.Vector3(), avatar: makeAvatar(0xff7a1a, PLAYER_PADDLE_SCALE), plan: null, drop: 0, stance: 0, spot: new THREE.Vector3(0, 0, 5.8) };
const cpu = {
  pos: new THREE.Vector3(0, 0, -5.8),
  drop: 0,
  avatar: makeAvatar(0x7b5cff, CPU_PADDLE_SCALE),
  plan: null,
  armDir: new THREE.Vector3(-0.35, -0.8, 0.45).normalize(),
  swingT: 0,
  swingOver: false, // the swing is a smash: the paddle comes down toward you
};
cpu.avatar.group.rotation.y = Math.PI;
const ball = { x: 0, y: 1, z: 4, vx: 0, vy: 0, vz: 0, state: 'hidden' }; // hidden | held | live | dead
// hits: shots so far this point, the serve is 1 (the serve and the return have to bounce: no volleys)
// smash: the last shot was a smash
const rally = { lastHitter: null, bounces: 0, hits: 0, smash: false };
const match = { you: 0, cpu: 0, server: 'P', over: false, overAt: 0 };
// what the result says about it: when it began (clock), the most shots in a rally, your fastest swing that hit (m/s)
const stats = { startAt: 0, longest: 0, top: 0 };
const view = { mode: 'pov' }; // pov | chase
let phase = 'lobby'; // lobby | setup | play
let clock = 0;
let cpuServeAt = Infinity;
let nextServeAt = Infinity;

// ---------------------------------------------------------------- online match (two desktops)
// Paired with another desktop, the opponent at the far end is that player instead of the CPU. Each
// desktop runs its own copy of the rally in its own frame (you at +Z), so everything sent is turned
// half round (x and z flipped) on arrival. Whoever hits sends the ball's new position and speed, and the
// other desktop catches the ball up for the time the message took. Whoever the ball is heading to makes
// the call on it (in, out, net, missed): that desktop sees it without any delay.
const net = {
  name: cleanName(localStorage.getItem('pb-name')) || `Player ${Math.floor(100 + Math.random() * 900)}`,
  state: 'off', // off | hosting | paired
  role: null, // host | guest: the host serves first and starts each match
  hostId: null, // our match code while hosting
  peerName: '',
  list: [], // open matches on the server
  shareUrl: '', // where other desktops open the game
  sentReady: false, // our paddle is ready and the other desktop knows
  peerReady: false,
  live: false, // an online match is being played
  matchNo: 0, // which match this is, so a late message from the last one is ignored
  rtt: 0.08, // s, round trip to the other desktop (smoothed)
  remote: null, // their latest pose, in our frame
  lastHeard: 0, // performance.now() of their last message
  lastSent: 0,
  pendingCall: null, // our own call on our own shot, used only if theirs never comes
  againAt: -Infinity, // guest: when we last asked for a new match
  msg: '', // shown in the online panel, e.g. "No open match with code …"
  msgUntil: 0,
  joining: 0, // when we asked to join a match (performance.now()), 0 once answered
  link: null, // on the website, the guest's own connection to the host's room, which carries the match
  linkQueue: [], // sent once that connection opens
  joinAsked: (new URLSearchParams(location.search).get('join') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5), // ?join=CODE in the link
};
function cleanName(s) {
  return String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20);
}
const vsPeer = () => net.state === 'paired';
const oppName = () => (vsPeer() ? net.peerName : 'CPU');
const oppSaid = () => (vsPeer() ? net.peerName : 'the computer');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const rallyId = () => match.you + match.cpu; // points played so far: the same on both desktops
const Q_HALF_TURN = new THREE.Quaternion().setFromAxisAngle(AXIS_Y, Math.PI); // their frame -> ours
const ballFix = new THREE.Vector3(); // eases the drawn ball onto a corrected path instead of jumping
const helloMsg = () => ({ k: 'hello', name: net.name, h: ctrl.heightM, hand: ctrl.hand, arm: ctrl.armLen });
function peerSend(d) {
  if (!net.link) {
    send({ t: 'peer', d });
    return;
  }
  const s = JSON.stringify({ t: 'peer', d });
  if (net.link.readyState === 1) net.link.send(s);
  else if (net.link.readyState === 0 && net.linkQueue.length < 50) net.linkQueue.push(s);
}
// On the website a match runs through the host's room, so the guest connects there too, with the key the
// server handed out. (On your own server.js the match goes through the usual connection: no `via`.)
function openPeerLink(via) {
  closePeerLink();
  const room = String(via?.room || '');
  const key = String(via?.key || '');
  if (!/^[A-Z0-9]{4}$/.test(room) || !/^[a-f0-9]{32}$/.test(key)) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const link = new WebSocket(`${proto}://${location.host}/ws?room=${room}&peer=${key}`);
  net.link = link;
  net.linkQueue = [];
  link.onopen = () => {
    for (const s of net.linkQueue.splice(0)) link.send(s);
  };
  link.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m?.t === 'peer' || m?.t === 'mp-left') onMessage(m);
  };
  link.onclose = () => {
    if (net.link !== link) return;
    net.link = null;
    if (vsPeer()) endOnline(`Lost the connection to ${net.peerName}`);
  };
}
function closePeerLink() {
  const link = net.link;
  net.link = null;
  net.linkQueue = [];
  if (link) {
    try {
      link.close();
    } catch {}
  }
}

// Before the ball bounces on your side: the best spot to meet it in the air, as a volley (`volley`, the
// one nearest where you wait) and above your head (`over`, a smash: the one closest to you). Each with
// where to stand, only if you can get there in time, and never with your feet in the kitchen.
const _air = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
function airContacts(home) {
  const b = Object.assign(_air, { x: ball.x, y: ball.y, z: ball.z, vx: ball.vx, vy: ball.vy, vz: ball.vz });
  const sh = rigP.shoulder;
  const res = { volley: null, over: null };
  let bestVolley = Infinity;
  let bestOver = Infinity;
  for (let i = 1; i <= 600; i++) {
    stepBall(b, DT, _ev);
    if (_ev.bounce || _ev.fence || b.z > HALF_L + 3) break;
    if (i % 3 || b.z < 1.2) continue; // (over the kitchen is fine, as long as your feet are behind it)
    const dy = b.y - sh.y; // relative to the standing shoulder
    const over = dy > tableP.foreTop + 0.08; // higher than a normal swing reaches: arm up, overhead
    if (b.y < VOLLEY_MIN || dy > tableP.overTop + 0.15) continue;
    const side = over ? 'over' : (b.x - player.pos.x) * ctrl.hand > -0.45 ? 'fore' : 'back';
    const off = reachOffset(tableP, side, dy);
    const sx = clamp(b.x - sh.x - off.x, -5, 5);
    const sz = b.z - off.z;
    if (sz < KITCHEN + 0.15) continue;
    const t = i * DT;
    const travel = Math.hypot(sx - player.pos.x, sz - player.pos.z);
    if (travel / PLAYER_SPEED + 0.25 > t) continue; // can't get there in time
    if (over) {
      // close to you, and at a comfortable height for an overhead (arm up, paddle up and a bit forward)
      const cost = travel + 1.5 * Math.abs(dy - tableP.over[10].y);
      if (cost < bestOver) {
        bestOver = cost;
        res.over = { kind: 'over', contact: new THREE.Vector3(b.x, b.y, b.z), stand: new THREE.Vector3(sx, 0, sz), t };
      }
    } else {
      // near where you wait, at a comfortable height (not down at your feet, not up at your face)
      const cost = Math.abs(sz - home) + 0.25 * travel + 1.5 * Math.max(0, 0.65 - b.y) + Math.max(0, b.y - 1.35);
      if (cost < bestVolley) {
        bestVolley = cost;
        res.volley = { kind: 'volley', contact: new THREE.Vector3(b.x, b.y, b.z), stand: new THREE.Vector3(sx, 0, sz), t };
      }
    }
  }
  return res;
}

function planPlayer() {
  // a comfortable height: on the way down below waist-chest height, or on the rise above the knees
  // (waiting deep behind the baseline is fine for you, the court runs back to 10.5 m)
  const pr = predict('P', 1.05, HALF_L + 3.6, 0.7);
  // contact: where the paddle should meet the ball, at clock time `at` (the hit guide shows both).
  // kind: 'bounce' (after it bounces), 'volley' or 'over' (in the air; over = a smash).
  // stepHint: you're back at the baseline and could smash this one from further up.
  const plan = { landing: pr.landing, target: null, contact: null, at: 0, out: !!(pr.landing && pr.landing.out), kind: 'bounce', stepHint: false };
  // In the air: up the court, or a high ball dropping near you at the baseline. Not the serve or the
  // return, those have to bounce.
  const home = STANCES[player.stance].z;
  const air = !plan.out && rally.hits >= 3 ? airContacts(home) : null;
  let pick = null;
  if (air) {
    if (air.over && (player.stance > 0 || air.over.stand.z >= home - 1.2)) pick = air.over;
    else if (air.volley && player.stance > 0) pick = air.volley;
    else if (air.over) plan.stepHint = true;
  }
  if (pick) {
    plan.kind = pick.kind;
    plan.target = pick.stand;
    plan.contact = pick.contact;
    plan.at = clock + pick.t;
  } else if (pr.contact && !plan.out) {
    const forehand = (pr.contact.x - player.pos.x) * ctrl.hand > -0.45;
    // Low balls: you reach them by pointing the paddle down, which bends your knees (see crouchFor),
    // so stand where a paddle pointed down meets them. Not below 0.3 m: lower still the paddle only
    // reaches beside your feet, so the ball is better met a little in front of you there.
    const off = reachOffset(tableP, forehand ? 'fore' : 'back', Math.max(pr.contact.y, 0.3) - rigP.shoulder.y);
    plan.target = new THREE.Vector3(
      clamp(pr.contact.x - rigP.shoulder.x - off.x, -5, 5),
      0,
      clamp(pr.contact.z - off.z, 0.4, 10.5)
    );
    plan.contact = pr.contact;
    plan.at = clock + pr.t;
  }
  player.plan = plan;
}

// Pro: where to smash a high ball of yours (a lob, a pop-up) out of the air, before it bounces: above its
// head, with its feet behind the kitchen, and only where it gets in time. The spot closest to it.
const _airA = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
function cpuOverhead() {
  const b = Object.assign(_airA, { x: ball.x, y: ball.y, z: ball.z, vx: ball.vx, vy: ball.vy, vz: ball.vz });
  const sh = rigA.shoulder;
  let best = null;
  let bestCost = Infinity;
  for (let i = 1; i <= 600; i++) {
    stepBall(b, DT, _ev);
    if (_ev.bounce || _ev.fence || b.z < -(HALF_L + 3)) break;
    if (i % 3) continue;
    const dy = b.y - sh.y; // relative to its shoulder
    if (b.y < SMASH_Y * rigA.s || dy <= tableA.foreTop + 0.08 || dy > tableA.overTop + 0.15) continue;
    // where it stands so its paddle meets the ball (it faces +Z, so its reach is turned round, as in planCpu)
    const off = reachOffset(tableA, 'over', dy);
    const sx = clamp(b.x + sh.x + off.x, -5, 5);
    const sz = b.z + off.z;
    if (sz > -(KITCHEN + 0.15)) continue; // feet in the kitchen: no volleys there
    const t = i * DT;
    const travel = Math.hypot(sx - cpu.pos.x, sz - cpu.pos.z);
    if (travel / assist.aiSpeed + 0.2 > t) continue; // can't get there in time
    // close to it, and at a comfortable height for an overhead
    const cost = travel + 1.5 * Math.abs(dy - tableA.over[10].y);
    if (cost < bestCost) {
      bestCost = cost;
      best = { contact: new THREE.Vector3(b.x, b.y, b.z), target: new THREE.Vector3(sx, 0, sz) };
    }
  }
  return best;
}

// air: false = play it off the bounce (a smash it couldn't get to after all)
function planCpu(air = true) {
  const pr = predict('A', 1.15);
  const miss = rally.smash ? 1 - assist.aiSmash : assist.aiMiss; // a smash mostly gets past it
  // over: smash it out of the air (Pro), at `contact`
  const plan = { contact: pr.contact, target: null, leave: false, whiff: Math.random() < miss, over: false };
  if (pr.landing && pr.landing.out && Math.random() > 0.12) plan.leave = true;
  // Pro smashes a high ball when it can get under it. Not the serve or the return of serve: those have
  // to bounce (the two-bounce rule).
  const over = air && !plan.leave && rally.hits >= 3 && Math.random() < assist.aiOver ? cpuOverhead() : null;
  if (over) {
    plan.over = true;
    plan.contact = over.contact;
    plan.target = over.target;
  } else if (pr.contact && !plan.leave) {
    const forehand = pr.contact.x - cpu.pos.x < 0.45; // CPU faces +Z, its forehand is toward -X
    const off = reachOffset(tableA, forehand ? 'fore' : 'back', pr.contact.y - rigA.shoulder.y);
    plan.target = new THREE.Vector3(pr.contact.x + rigA.shoulder.x + off.x, 0, clamp(pr.contact.z + off.z, -10.5, -0.4));
  }
  cpu.plan = plan;
}

// ---------------------------------------------------------------- rules & scoring
function pointTo(winner, reason) {
  if (ball.state !== 'live') return;
  if (vsPeer() && rally.lastHitter === 'P') {
    // our own shot: the other desktop makes the call. Keep ours in case theirs never comes.
    if (!net.pendingCall) net.pendingCall = { winner, reason, at: clock, n: rallyId() };
    return;
  }
  awardPoint(winner, reason);
  if (vsPeer()) peerSend({ k: 'pt', w: winner, r: reason, sc: [match.you, match.cpu], g: net.matchNo });
}

function awardPoint(winner, reason, score = null) {
  ball.state = paused() ? 'hidden' : 'dead'; // (their call, just as the match paused: the ball stays away)
  net.pendingCall = null;
  marker.visible = false;
  player.plan = null;
  cpu.plan = null;
  setStance(0); // back to the baseline for the next point (a step from here on counts for it)
  if (score) [match.you, match.cpu] = score;
  else if (winner === 'P') match.you++;
  else match.cpu++;
  match.server = winner;
  stats.longest = Math.max(stats.longest, rally.hits);
  const tone = winner === 'P' ? 'you' : 'them'; // the call is in the colour of whoever won the point
  // the crowd (indoors) cheers every point: the longer the rally the louder, a smash louder still
  venue.cheer = clamp(0.35 + rally.hits * 0.05 + (rally.smash ? 0.3 : 0), 0.3, 1);
  venue.msg = matchPoint() || `POINT ${winner === 'P' ? 'YOU' : oppName().toUpperCase()}`;
  const lead = Math.abs(match.you - match.cpu);
  if ((match.you >= WIN_SCORE || match.cpu >= WIN_SCORE) && lead >= 2) {
    match.over = true;
    match.overAt = clock;
    const youWon = match.you > match.cpu;
    venue.cheer = 1;
    venue.msg = youWon ? 'YOU WIN' : `${oppName().toUpperCase()} WINS`;
    updateScore();
    banner(reason, '', RESULT_AFTER * 1000, tone); // (the last point, then how it ended)
    sfxWin(youWon);
    resultSoon();
    sendScore(youWon ? 'You win!' : `${oppName()} wins`, true);
    return;
  }
  updateScore();
  banner(reason, winner === 'P' ? 'Your point' : `Point to ${oppSaid()}`, 1500, tone);
  sendScore(reason);
  nextServeAt = clock + 1.7;
}

function sendScore(msg, over = false) {
  send({ t: 'score', you: match.you, cpu: match.cpu, msg, over, opp: vsPeer() ? net.peerName : null });
}
// one point from winning the match (to WIN_SCORE, by 2): said on the scoreboard
function matchPoint() {
  const top = Math.max(match.you, match.cpu);
  return !match.over && top >= WIN_SCORE - 1 && match.you !== match.cpu ? 'MATCH POINT' : '';
}

function setupServe() {
  nextServeAt = Infinity;
  cpuServeAt = Infinity; // a new match started during the CPU's serve countdown
  Object.assign(rally, { lastHitter: null, bounces: 0, hits: 0, smash: false });
  player.plan = null;
  cpu.plan = null;
  marker.visible = false;
  ball.vx = ball.vy = ball.vz = 0;
  ball.state = 'held';
  player.vel.set(0, 0, 0);
  // the stance was set back to the baseline when the last point ended: a step since then stands
  const evenScore = (match.server === 'P' ? match.you : match.cpu) % 2 === 0;
  if (match.server === 'P') {
    player.pos.set(evenScore ? 1.5 : -1.5, 0, HALF_L + 0.35);
    cpu.pos.set(evenScore ? -1.5 : 1.5, 0, -HALF_L + 0.5);
    banner('Your serve', 'Swing to serve', 1300);
  } else {
    cpu.pos.set(evenScore ? -1.5 : 1.5, 0, -HALF_L - 0.35);
    player.pos.set(evenScore ? 1.5 : -1.5, 0, HALF_L - 0.6);
    if (vsPeer()) banner(`${net.peerName} serves`, '', 1300); // they swing when they're ready
    else cpuServeAt = clock + 1.4;
  }
  player.spot.copy(player.pos);
  venue.msg = matchPoint() || (match.server === 'P' ? 'YOUR SERVE' : `${oppName().toUpperCase()} SERVES`);
  updateScore();
}

// on to the court, for a match or a warm-up: what covers it goes, and the score comes up
function onCourt() {
  phase = 'play';
  resultAt = Infinity;
  lastHitSpeed = 0;
  hide('setup');
  hide('result');
  if (ctrl.source !== 'none') hide('lobby'); // no paddle (the phone dropped out): keep showing how to connect
  show('court');
  machine.pos.x = 0; // (from wherever it was on the start screen)
  applyTrainScene(); // the score, and the opponent back at the far end (after a warm-up)
}

function startMatch() {
  // online, the host serves first
  Object.assign(match, { you: 0, cpu: 0, server: vsPeer() && net.role === 'guest' ? 'A' : 'P', over: false });
  net.pendingCall = null;
  Object.assign(stats, { startAt: clock, longest: 0, top: 0 });
  onCourt();
  setStance(0);
  if (ctrl.source === 'none') pause.mine = 'gone'; // no paddle (the phone dropped out): it waits for one
  if (pause.mine && vsPeer()) peerSend({ k: 'pause' }); // (said again: theirs may have been over when we paused)
  if (paused()) {
    haltPlay(); // a phone is away: the match waits for it
    afterBanner();
  } else setupServe();
  sendScore('Game on!');
  renderOnline();
}

// ---------------------------------------------------------------- pause
// Your phone dropped out of a match: its connection closed, or a phone (re)connected ('gone'), or it went
// quiet, no paddle readings for a while ('quiet': the screen went off, another app in front). Nothing is
// played until it's back: the point being played is played again (no one wins it), the score stays. It's
// back when its readings come again from its play screen (it woke up, or reconnected by itself), or Play
// is tapped after a new setup. Online, the other desktop waits too (theirs: their phone is away).
const pause = { mine: null, theirs: false }; // mine: null | 'gone' | 'quiet'
const paused = () => !!pause.mine || pause.theirs;
const PHONE_QUIET = 2.5; // s without a paddle reading

function pauseMine(why) {
  if (phase !== 'play' || match.over) return;
  const was = pause.mine;
  pause.mine = why === 'gone' || was === 'gone' ? 'gone' : 'quiet';
  if (was) return;
  if (vsPeer()) peerSend({ k: 'pause' });
  haltPlay();
  afterBanner();
}

// What the match is waiting for, said in the banner (the phone gone: the code to scan says it, or the
// steps of a new setup)
function pauseLine() {
  if (phase !== 'play' || match.over) return null;
  if (pause.mine === 'quiet') return ['Paused', 'Your phone went quiet. Wake it up to carry on.'];
  if (pause.theirs && !pause.mine) return ['Paused', `Waiting for ${net.peerName}’s phone`];
  return null;
}
// a banner's time is up (or there's nothing new to say): off, or back to why the match is paused
function afterBanner() {
  const line = pauseLine();
  if (line) banner(line[0], line[1], 0);
  else clearBanner();
}

// the point being played stops, to be played again from the serve, and no serve comes until play goes on
function haltPlay() {
  if (phase !== 'play') return;
  ball.state = 'hidden';
  Object.assign(rally, { lastHitter: null, bounces: 0, hits: 0, smash: false });
  player.plan = null;
  cpu.plan = null;
  marker.visible = false;
  nextServeAt = cpuServeAt = Infinity;
  net.pendingCall = null;
  // training: the ball in flight is fed again, and the machine waits
  train.cur = train.next = null;
  train.feedAt = train.drillAt = Infinity;
  setStance(0); // every point starts at the baseline
}

function resumeMine() {
  if (!pause.mine) return;
  pause.mine = null;
  hide('setup');
  if (vsPeer()) peerSend({ k: 'resume' });
  goOn();
}

// Every paddle is back: the point that was cut off is played again (same server), after a moment to get
// ready. Online, not before the match itself has started.
function goOn() {
  if (phase !== 'play' || match.over) return;
  if (paused()) {
    afterBanner();
    return;
  }
  if (vsPeer() && !net.live) {
    banner(`Waiting for ${net.peerName}`, 'It starts when both paddles are ready', 0);
    return;
  }
  if (train.on) {
    trainResume();
    return;
  }
  setupServe();
  if (cpuServeAt < Infinity) cpuServeAt = clock + 3;
  banner('Back on!', match.server === 'P' ? 'Your serve' : `${vsPeer() ? net.peerName : 'The computer'} serves`, 1800);
  sendScore('Back on!');
}

// the phone is gone (its connection closed, or ours to the server): pause, and show the code to scan again
function phoneGone() {
  rtcStop();
  if (ctrl.source !== 'phone') return;
  ctrl.source = 'none';
  ctrl.sweeping = false;
  ctrl.phonePlaying = false;
  resetPhoneTrack();
  if (match.over && phase === 'play') return renderResult(); // (how it ended stays up: often it's the phone that's paying for the coffee)
  if (screenNow === 'menu' && phase === 'lobby') {
    // picking, or waiting for a friend: you stay there, and the code comes up when it's needed
    renderLobby();
    if (net.state !== 'off') lobbyNote('Your phone disconnected. Scan the code again to carry on.');
    return;
  }
  pauseMine('gone');
  if (!pause.mine && phase !== 'play') phase = 'lobby';
  // back to the code to scan (with the match link too, if a friend is in it)
  lobbyStep(net.state !== 'off' ? 'friend' : train.on ? 'train' : 'cpu');
  lobbyNote(pause.mine ? `${train.on ? 'The warm-up is' : 'The match is'} paused. Your phone disconnected: scan the code again to carry on.` : 'Your phone disconnected. Scan the code again to carry on.');
  show('lobby');
  hide('setup');
}

function rules(ev) {
  if (ev.fence) {
    // into the fence: out if it never bounced on their side, a winner if it bounced in first
    const side = ball.z > 0 ? 'P' : 'A';
    if (side === rally.lastHitter || rally.bounces === 0) pointTo(opp(rally.lastHitter), 'Out!');
    else pointTo(rally.lastHitter, side === 'P' ? 'Missed it' : 'Winner!');
    return;
  }
  if (ev.cross) {
    if (Math.abs(ball.x) < NET_POST_X + 0.05 && ball.y - BALL_R < netHeightAt(ball.x)) {
      // into the net: kill it on the hitter's side
      const hitterSide = rally.lastHitter === 'P' ? 1 : -1;
      ball.z = hitterSide * (BALL_R + 0.02);
      ball.vz = hitterSide * 0.4;
      ball.vx *= 0.3;
      ball.vy = Math.min(0, ball.vy);
      netSound();
      pointTo(opp(rally.lastHitter), 'Into the net');
      return;
    }
    rally.bounces = 0;
  }
  if (ev.bounce) {
    const side = ball.z > 0 ? 'P' : 'A';
    if (side === rally.lastHitter) {
      pointTo(opp(side), 'Fault');
      return;
    }
    rally.bounces++;
    const fault = rally.bounces === 1 ? (inBounds(ball) ? serveFault(ball) : 'Out!') : null;
    if (fault) pointTo(side, fault);
    else if (rally.bounces >= 2) pointTo(rally.lastHitter, side === 'P' ? 'Missed it' : 'Winner!');
  }
}

// ---------------------------------------------------------------- stepping up and back the court
// A swipe up on the phone, a tap on a spot there, a real step toward the screen (the phone feels it), W, ↑ or the mouse wheel moves
// you up one spot, a step back moves you back. Where you wait decides how you take the next ball.
function setStance(n) {
  n = clamp(Math.round(n), 0, STANCES.length - 1);
  const changed = n !== player.stance;
  player.stance = n;
  showCourt();
  send({ t: 'stance', n });
  // the ball already on its way to you: meet it from the new spot
  if (changed && ball.state === 'live' && rally.lastHitter !== 'P') planPlayer();
  return changed;
}

// d: +1 a step up the court, -1 a step back. Or `to`: straight to that spot (tapped on the phone).
// Taken at any moment of play, between points and before the serve too, and you go there at once,
// except to serve (from the baseline) or to meet a ball already on its way that has to bounce.
// The phone shows the move as it sends it; every step gets the spot back, to put the phone right.
let stepped = false; // you've taken one: no need to say how
function stepCourt(d, to = null) {
  if (phase !== 'play' || screenNow !== 'play') {
    send({ t: 'stance', n: player.stance });
    return;
  }
  const n = to == null ? player.stance + Math.sign(d) : clamp(Math.round(to), 0, STANCES.length - 1);
  if (n === player.stance || n < 0 || n >= STANCES.length) {
    if (d > 0 && n >= STANCES.length) toast('You’re at the net already');
    send({ t: 'stance', n: player.stance });
    return;
  }
  const up = n > player.stance;
  stepped = true;
  setStance(n);
  // said, or the move would look ignored
  let after = '';
  if ((ball.state === 'held' || (ball.state === 'dead' && !match.over)) && match.server === 'P') after = 'after your serve';
  else if (up && ball.state === 'live' && player.plan?.target && player.plan.kind === 'bounce') after = 'after this shot';
  toast(`${up ? 'Up' : 'Back'} to ${STANCES[n].to}`, 1100, after);
  chime(up ? 330 : 250, 0.08, 0.16);
}

// ---------------------------------------------------------------- hitting
const paddlePrev = new THREE.Vector3();
const paddleNow = new THREE.Vector3();
let hitCooldown = 0;

// closest approach of two points moving in straight lines over one physics step
const _r0 = new THREE.Vector3();
const _dr = new THREE.Vector3();
function sweptClosest(b0, b1, p0, p1, out) {
  _r0.subVectors(b0, p0);
  _dr.subVectors(b1, p1).sub(_r0);
  const dd = _dr.lengthSq();
  out.t = dd > 1e-9 ? clamp(-_r0.dot(_dr) / dd, 0, 1) : 0;
  out.d = _r0.addScaledVector(_dr, out.t).length();
  return out;
}

const _hitPaddle = { d: 0, t: 0 };
const _hitBody = { d: 0, t: 0 };
const _chest = new THREE.Vector3();
function tryPlayerHit(b0, b1, p0, p1) {
  if (hitCooldown > 0) return;
  const held = ball.state === 'held' && match.server === 'P';
  const live = ball.state === 'live' && ball.z > -0.05 && rally.lastHitter !== 'P';
  if (!held && !live) return;
  // every hit (and the serve) needs a swing: a paddle held still lets the ball through
  if (clock - ctrl.swingAt > SWING_WINDOW) return;
  // Contact is taken where the ball passes closest (t < 1: not while it is still coming in), so the
  // ball turns around near the paddle rather than at the edge of the zone.
  const hp = sweptClosest(b0, b1, p0, p1, _hitPaddle);
  let t = hp.t;
  let off = hp.d / zone.r;
  let hit = hp.d <= Math.min(0.15, zone.r) || (hp.t < 1 && hp.d <= zone.r);
  if (!hit && live && zone.bodyR > 0) {
    // Large: a ball coming straight at you is hit by swinging as it reaches the space in front of your chest
    const s = rigP.s;
    _chest.set(player.pos.x + 0.05 * ctrl.hand * s, 1.12 * s - player.drop, player.pos.z - 0.38 * s);
    const hb = sweptClosest(b0, b1, _chest, _chest, _hitBody);
    if (hb.t < 1 && hb.d <= zone.bodyR) {
      hit = true;
      t = hb.t;
      off = 0.7;
    }
  }
  if (!hit) return;
  const contact = b0.clone().lerp(b1, t);
  if (live && contact.z > player.pos.z + 0.35) return; // already past you
  playerHit(contact, clamp(off, 0, 1));
}

function playerHit(contact, offCenter) {
  const serve = ball.state === 'held';
  const p = clamp((ctrl.swingPeak - 2) / 13, 0, 1);
  const inAir = rally.bounces === 0; // taken before it bounced (training wants to know)
  // aim from contact timing: meet the ball early (out in front) = cross-court,
  // late (beside you) = down the line / inside-out. Works the same for forehand and backhand.
  const armYaw = Math.atan2(ctrl.dir.x, -ctrl.dir.z);
  const neutral = (armYaw * ctrl.hand >= 0 ? 1 : -1) * ctrl.hand * NEUTRAL_YAW;
  const aim = clamp((armYaw - neutral) / (40 * D2R), -1, 1); // -1 = far left line, +1 = far right line
  // loft from the face: open face (screen turned to the sky) = lob, closed hard = into the net
  const n = ctrl.normal.clone();
  if (n.z > 0) n.negate();
  const err = offCenter * offCenter * (0.2 + p * 0.6);
  let v = null;
  // Smash: a hard swing at a ball above your head (at the net, from shoulder height). Hit down at the
  // open court: where the paddle points, or, with it pointing up (as it does overhead), away from them.
  const live = ball.state === 'live';
  const smashY = (contact.z < KITCHEN + 1.4 ? SMASH_Y_NET : SMASH_Y) * rigP.s;
  if (live && contact.y >= smashY && p >= SMASH_POWER) {
    const pitch = Math.asin(clamp(ctrl.dir.y, -1, 1));
    const w = smooth01((70 * D2R - pitch) / (35 * D2R)); // how much the paddle's aim counts
    const away = (cpu.pos.x > 0.3 ? -1 : cpu.pos.x < -0.3 ? 1 : Math.sign(Math.random() - 0.5)) * rand(1.3, 2.4);
    const tx = clamp(w * aim * (HALF_W - 0.5) + (1 - w) * away + gauss() * err, -(HALF_W - 0.2), HALF_W - 0.2);
    v = solveSmash(contact, tx, 15 + p * 11, -(2.4 + p * 1.2));
  }
  const smash = !!v;
  if (!v) {
    let tz = -(1.8 + p * 4.3);
    let hSpeed = 7 + p * 13;
    if (n.y > 0.5) {
      tz = -(5.3 + p * 1.2);
      hSpeed = 6 + p * 2.5;
    }
    let tx = aim * (HALF_W - 0.35);
    if (serve) {
      // into the diagonal box: the timing picks the spot across it, and a gentle swing still clears the kitchen
      tx = serveBox() * (HALF_W / 2) + aim * (HALF_W / 2 - 0.35);
      tz = Math.min(tz, -(2.3 + p * 3.8));
    }
    tx = clamp(tx + gauss() * err, -4, 4);
    tz += gauss() * err * 0.7;
    v = solveShot(contact, tx, tz, hSpeed);
    if (n.y < -0.6 && p > 0.4) v.vy *= 0.45; // rolled it over
  }
  Object.assign(ball, { x: contact.x, y: Math.max(contact.y, BALL_R + 0.02), z: contact.z, vx: v.vx, vy: v.vy, vz: v.vz, state: 'live' });
  rally.lastHitter = 'P';
  rally.bounces = 0;
  rally.hits++;
  rally.smash = smash;
  player.plan = null;
  hitCooldown = 0.25;
  net.pendingCall = null;
  if (vsPeer()) peerSend({ k: 'hit', b: [ball.x, ball.y, ball.z, ball.vx, ball.vy, ball.vz], g: net.matchNo, n: rallyId(), s: smash ? 1 : 0 });
  else if (train.on) trainOnHit(smash, inAir);
  else planCpu();
  lastHitSpeed = ctrl.swingPeak;
  lastHitSmash = smash;
  stats.top = Math.max(stats.top, ctrl.swingPeak);
  if (smash) smashFx('SMASH!');
  else {
    trail.material.color.setHex(TRAIL_COLOR);
    hitSound(serve);
  }
  toPhone({ t: 'hit', power: smash ? 1 : p, smash });
}

// Pro's smash of a high ball (see cpuOverhead): down hard into your court, short, mostly away from you
// and now and then straight at you. null when it can't hit down on it from there.
function cpuSmash(from) {
  const away = player.pos.x > 0.3 ? -1 : player.pos.x < -0.3 ? 1 : Math.sign(Math.random() - 0.5);
  const tx = Math.random() < 0.35 ? player.pos.x : away * rand(1.3, 2.4);
  return solveSmash(from, clamp(tx + gauss() * assist.aiErr * 0.3, -(HALF_W - 0.2), HALF_W - 0.2), rand(17, 21), rand(2.4, 3.4));
}

// the ball you hit back: deep, short (a drop), or high when it gets away from them.
// over: a high ball it got under (Pro), smashed if it can be.
function cpuHit(over = false) {
  const from = new THREE.Vector3(ball.x, ball.y, ball.z);
  let v = over ? cpuSmash(from) : null;
  const smash = !!v;
  if (!v) {
    const atNet = player.pos.z < 4.6; // you've come up the court
    const hard = Math.hypot(ball.vx, ball.vz) > 14;
    // A pop-up (a ball you can smash, if you're up the court): more often off your hard shots, always
    // when it got its paddle on your smash. A lob when you're up at the net.
    const pop = rally.smash ? 1 : assist.aiPop + (hard ? 0.12 : 0) + (atNet ? 0.05 : 0);
    const lob = atNet ? assist.aiLob : 0.02;
    const r = Math.random();
    if (r < pop) {
      const tx = clamp(rand(-2.0, 2.0) + gauss() * assist.aiErr * 0.3, -2.9, 2.9);
      v = solveLob(from, tx, rand(2.6, 4.4) + gauss() * assist.aiErr * 0.3, rand(3.0, 4.2));
    } else if (r < pop + lob) {
      v = solveLob(from, rand(-2.2, 2.2) + gauss() * assist.aiErr * 0.3, rand(5.0, 6.2) + gauss() * assist.aiErr * 0.4, rand(4.2, 5.4));
    } else {
      const deep = Math.random() < 0.72;
      let tx = Math.random() < 0.6 ? (player.pos.x > 0 ? rand(-2.7, 0.3) : rand(-0.3, 2.7)) : rand(-2.6, 2.6);
      let tz = deep ? rand(3.6, 6.2) : rand(0.9, 2.0);
      let hSpeed = deep ? rand(9, 15) : rand(5, 7);
      if (deep && atNet && Math.random() < 0.35) {
        // at your feet: dipping as it reaches you
        tz = clamp(player.pos.z + rand(-0.4, 0.9), 2.4, 6.2);
        hSpeed = rand(10, 13);
      }
      tx += gauss() * assist.aiErr * 0.45;
      tz += gauss() * assist.aiErr * 0.45;
      v = solveShot(from, tx, tz, hSpeed);
    }
  }
  Object.assign(ball, { vx: v.vx, vy: v.vy, vz: v.vz, state: 'live' });
  rally.lastHitter = 'A';
  rally.bounces = 0;
  rally.hits++;
  rally.smash = smash;
  cpu.plan = null;
  cpu.swingT = 0.3;
  cpu.swingOver = smash;
  planPlayer();
  if (smash) smashFx('SMASH!', 'The computer', true);
  else {
    trail.material.color.setHex(TRAIL_COLOR);
    hitSound();
  }
}

function cpuServe() {
  cpuServeAt = Infinity;
  const tx = -Math.sign(cpu.pos.x || 1) * rand(0.8, 2.4);
  const tz = rand(4.2, 6.2);
  const v = solveShot(new THREE.Vector3(ball.x, ball.y, ball.z), tx, tz, rand(9, 11));
  Object.assign(ball, { vx: v.vx, vy: v.vy, vz: v.vz, state: 'live' });
  rally.lastHitter = 'A';
  rally.bounces = 0;
  rally.hits = 1;
  trail.material.color.setHex(TRAIL_COLOR);
  cpu.swingT = 0.3;
  cpu.swingOver = false;
  planPlayer();
  hitSound(true);
}

// A smash: the big moment. Shake the view, a heavier sound, an orange trail. theirs: the other side's
// smash, coming at you: a smaller shake, and the word goes up high, out of the way of the ball.
const fx = { shake: 0 };
function smashFx(text, sub = '', theirs = false) {
  fx.shake = theirs ? 0.2 : 0.35;
  trail.material.color.setHex(0xffa040);
  banner(text, sub, 750, theirs ? 'them' : 'you', theirs ? 'smash theirs' : 'smash');
  playAt('smash', 1, ball.x, ball.y, ball.z);
}

// ---------------------------------------------------------------- training (the ball machine)
// A warm-up before the match, and a workout in disguise: no opponent, a ball machine at the far end
// that fires one ball after another through a set of drills. Each drill is one kind of swing, repeated:
// short soft ones at the net, big strong ones from the baseline, volleys, overheads, then combinations.
// The green patch on the far court is where the ball should land. Every ball is marked: on target
// (in the green), in (over the net and in the court) or a miss, with a word on what to change.
// The level (Easy, Normal, Pro) sets how fast the balls come and how short the rest between them is.
// Picked on the start screen (Training), with T on the monitor or Training on the phone.
//   stance - where you stand for it (see STANCES); the drill moves you there
//   mz     - where the machine rolls to, to fire it
//   air    - it may be taken before it bounces (the others have to bounce, as a serve does)
//   zone   - the green: from .. to, in metres past the net
const SHOTS = {
  dink: { stance: 2, mz: -2.9, air: false, zone: [0, 3.2] },
  volley: { stance: 2, mz: -4.2, air: true, zone: [KITCHEN, HALF_L] },
  drive: { stance: 0, mz: -6.0, air: false, zone: [3.6, HALF_L] },
  smash: { stance: 1, mz: -4.2, air: true, zone: [0, HALF_L] },
};
// seq: the balls of the drill, round and round. 'drive:F' = a drive to your forehand, B = backhand,
// FW / BW = wide to that side (you run for it), M = down the middle.
const DRILLS = [
  { name: 'Soft touch', tip: 'Up at the net. A short, soft swing that drops the ball in the green.', n: 8, seq: ['dink:F', 'dink:B'] },
  { name: 'Volleys', tip: 'Up at the net. Punch it out of the air, before it bounces.', n: 8, seq: ['volley:F', 'volley:B'] },
  { name: 'Forehand drives', tip: 'From the baseline. A big, strong swing that lands deep, in the green.', n: 8, seq: ['drive:F'] },
  { name: 'Backhand drives', tip: 'From the baseline. Swing across your body, strong and deep.', n: 8, seq: ['drive:B'] },
  { name: 'Side to side', tip: 'From the baseline. Wide to one side, then the other. Keep swinging.', n: 10, seq: ['drive:FW', 'drive:BW'] },
  { name: 'Soft, then strong', tip: 'A soft one up at the net, then a strong one from the baseline.', n: 10, seq: ['dink:F', 'drive:F', 'dink:B', 'drive:B'] },
  { name: 'Overheads', tip: 'From mid-court. Paddle up, then swing down hard.', n: 6, seq: ['smash:M'] },
  { name: 'Mix it up', tip: 'Anything can come. Watch where you’re moved to, and the green.', n: 12, seq: null },
];
const MIX = ['dink:F', 'dink:B', 'volley:F', 'volley:B', 'drive:F', 'drive:B', 'drive:FW', 'drive:BW', 'smash:M'];

// cur: the ball in play { type, side, wide, fedAt, hit, air, smash }; next: the one the machine is about to fire
const train = {
  on: false,
  drill: 0,
  ball: 0, // balls of this drill done with
  results: [], // of this drill: 'target' | 'in' | 'miss'
  cur: null,
  next: null,
  feedAt: Infinity,
  drillAt: Infinity, // when the next drill starts (or the warm-up ends)
  cued: false,
  done: false,
  startAt: 0,
  endAt: 0,
  balls: 0,
  inCount: 0,
  target: 0,
  streak: 0,
  top: 0, // fastest swing that hit a ball, m/s
};

// the machine: a box on wheels with a hopper of balls on top and a barrel that turns to aim
const MUZZLE_Y = 0.68;
const MUZZLE_Z = 0.62;
const machine = (() => {
  const group = new THREE.Group();
  const mesh = (geo, mat, x, y, z, parent = group) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    parent.add(m);
    return m;
  };
  const teal = litMat({ color: 0x1f7f86, roughness: 0.55 });
  const dark = litMat({ color: 0x1d232b, roughness: 0.7 });
  const trim = litMat({ color: 0xff7a1a, roughness: 0.5, side: THREE.DoubleSide });
  mesh(new THREE.BoxGeometry(0.62, 0.08, 0.68), dark, 0, 0.24, 0);
  mesh(new THREE.BoxGeometry(0.56, 0.5, 0.6), teal, 0, 0.53, 0);
  for (const x of [-0.34, 0.34]) mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.07, 18), dark, x, 0.14, -0.14).rotation.z = Math.PI / 2;
  mesh(new THREE.SphereGeometry(0.06, 10, 8), dark, 0, 0.06, 0.26);
  mesh(new THREE.CylinderGeometry(0.32, 0.2, 0.3, 18, 1, true), trim, 0, 0.93, -0.04);
  for (const [x, y, z] of [[-0.12, 0.98, -0.1], [0.1, 0.99, -0.12], [0, 0.97, 0.08], [0.13, 1.03, 0.04], [-0.1, 1.04, 0.02]]) {
    const b = makeBall(BALL_R * 1.5);
    b.position.set(x, y, z);
    b.rotation.set(x * 40, y * 40, z * 40); // (each turned its own way)
    group.add(b);
  }
  // the head turns and tilts to aim; the barrel points along its +Z (toward you)
  const head = new THREE.Group();
  head.position.set(0, 0.62, 0.3);
  head.rotation.order = 'YXZ';
  group.add(head);
  mesh(new THREE.BoxGeometry(0.2, 0.2, 0.1), dark, 0, 0, 0, head);
  mesh(new THREE.CylinderGeometry(0.06, 0.075, 0.34, 14), dark, 0, 0, 0.17, head).rotation.x = Math.PI / 2;
  // a lamp on the front: orange just before it fires
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: 0x2bd47d }));
  lamp.position.set(0.2, 0.7, 0.31);
  group.add(lamp);
  group.visible = false;
  scene.add(group);
  return { group, head, lamp, pos: new THREE.Vector3(0, 0, SHOTS.drive.mz), goalZ: SHOTS.drive.mz, kick: 0 };
})();

// the green: where the ball should land
const zoneMesh = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.MeshBasicMaterial({ color: 0x3dff8a, transparent: true, opacity: 0.45, depthWrite: false })
);
zoneMesh.rotation.x = -Math.PI / 2;
// From the baseline the far court is a thin strip on screen, so a low see-through ribbon stands along each
// edge of the green as well: upright, it shows from anywhere. (The ball goes straight through it.)
const ZONE_WALL = 0.3;
const zoneWalls = [0, 1, 2, 3].map(() => {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: 0x3dff8a, transparent: true, opacity: 0.3, depthWrite: false, side: THREE.DoubleSide })
  );
  m.position.y = ZONE_WALL / 2;
  return m;
});
zoneWalls[2].rotation.y = zoneWalls[3].rotation.y = Math.PI / 2;
const zoneBox = new THREE.Group();
zoneBox.add(zoneMesh, ...zoneWalls);
zoneBox.visible = false;
scene.add(zoneBox);
// near .. far: metres past the net
function placeZone(near, far) {
  const w = HALF_W * 2;
  zoneMesh.scale.set(w, far - near, 1);
  zoneMesh.position.set(0, 0.014, -(near + far) / 2);
  zoneWalls[0].scale.set(w, ZONE_WALL, 1);
  zoneWalls[0].position.z = -near;
  zoneWalls[0].visible = near > 0.1; // (not along the net itself)
  zoneWalls[1].scale.set(w, ZONE_WALL, 1);
  zoneWalls[1].position.z = -far;
  for (const i of [2, 3]) {
    zoneWalls[i].scale.set(far - near, ZONE_WALL, 1);
    zoneWalls[i].position.set(i === 2 ? -HALF_W : HALF_W, ZONE_WALL / 2, -(near + far) / 2);
  }
  zoneBox.visible = true;
}
// and a ring where yours did land: green on target, yellow in, red out
const landMark = new THREE.Mesh(
  new THREE.RingGeometry(0.12, 0.2, 32),
  new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false })
);
landMark.rotation.x = -Math.PI / 2;
landMark.position.y = 0.018;
landMark.visible = false;
scene.add(landMark);

function setAvatarVisible(av, v) {
  av.group.visible = v;
  av.paddle.visible = v;
  for (const arm of [av.arm, av.off]) for (const m of Object.values(arm)) m.visible = v;
}

// what the mode shows: the machine or the opponent, the drill panel or the score. (On the start screen
// they are both there: see "across the net".)
function applyTrainScene() {
  const on = train.on;
  const both = screenNow === 'menu' && phase !== 'play';
  machine.group.visible = on || both;
  setAvatarVisible(cpu.avatar, !on || both);
  if (!on || screenNow !== 'play') zoneBox.visible = landMark.visible = false;
  $('train').classList.toggle('hidden', !on || phase !== 'play');
  $('score').classList.toggle('hidden', on || phase !== 'play');
}

// Training on or off: Training on the start screen, T on the monitor, Training on the phone. In the middle
// of play it starts the other one at once (a warm-up, or a match against the CPU). Not during an online match.
function setTraining(on) {
  on = !!on && !vsPeer();
  if (train.on !== on) {
    train.on = on;
    applyTrainScene();
    syncOptions();
    if (lobby.step === 'cpu' || lobby.step === 'train') lobbyStep(on ? 'train' : 'cpu');
    if (phase === 'play') {
      if (on) startTraining();
      else startMatch();
    }
  }
  send({ t: 'mode-state', train: train.on });
}

// R, Restart warm-up on the phone, a hard swing after the last drill, or Play on the phone
function startTraining() {
  Object.assign(match, { you: 0, cpu: 0, server: 'A', over: false }); // (no serve of yours to wait for)
  onCourt();
  Object.assign(rally, { lastHitter: null, bounces: 0, hits: 0, smash: false });
  Object.assign(train, { drill: 0, ball: 0, results: [], cur: null, next: null, feedAt: Infinity, drillAt: Infinity, cued: false, done: false });
  Object.assign(train, { startAt: clock, endAt: 0, balls: 0, inCount: 0, target: 0, streak: 0, top: 0 });
  ball.state = 'hidden';
  nextServeAt = cpuServeAt = Infinity;
  player.plan = cpu.plan = null;
  marker.visible = false;
  setStance(0);
  renderTrain();
  if (ctrl.source === 'none') pause.mine = 'gone'; // no paddle (the phone dropped out): it waits for one
  if (paused()) {
    haltPlay();
    afterBanner();
  } else beginDrill(0);
  sendTrainScore('Warm-up!');
  renderOnline();
}

function beginDrill(i) {
  const d = DRILLS[i];
  Object.assign(train, { drill: i, ball: 0, results: [], cur: null, drillAt: Infinity });
  banner(d.name, d.tip, 2600);
  chime(523, 0.14, 0.16);
  renderTrain();
  queueBall(2.4);
}

// the next ball of the drill: you are moved to where it is played from, the machine rolls to where it
// fires from, and the green moves to where the ball should go
function queueBall(delay, again = null) {
  const d = DRILLS[train.drill];
  const code = again ? null : d.seq ? d.seq[train.ball % d.seq.length] : MIX[Math.floor(Math.random() * MIX.length)];
  const next = again || { type: code.split(':')[0], side: code.split(':')[1][0], wide: code.endsWith('W') };
  const shot = SHOTS[next.type];
  train.next = next;
  train.feedAt = clock + Math.max(1, delay);
  train.cued = false;
  machine.goalZ = shot.mz;
  setStance(shot.stance);
  placeZone(shot.zone[0], shot.zone[1]);
}

const _feedFrom = new THREE.Vector3();
function feedBall() {
  const s = train.next;
  train.next = null;
  const k = assist.feedPace;
  const from = _feedFrom.set(machine.pos.x, MUZZLE_Y, machine.pos.z + MUZZLE_Z);
  const side = s.side === 'F' ? ctrl.hand : s.side === 'B' ? -ctrl.hand : 0; // your forehand is on your paddle hand's side
  const lat = side ? side * (s.wide ? rand(2.0, 2.4) : rand(1.0, 1.5)) : rand(-0.5, 0.5);
  let v;
  if (s.type === 'dink') v = solveShot(from, lat * 0.7, rand(1.0, 1.6), 4.2 * k); // short and slow, into your kitchen
  else if (s.type === 'volley') v = solveShot(from, lat * 0.9, 4.8, 9.5 * k); // flat, chest high as it reaches you at the net
  else if (s.type === 'smash') v = solveLob(from, lat, rand(3.0, 3.8), rand(3.6, 4.2)); // popped up, to hit down on
  else v = solveShot(from, lat, rand(3.2, 4.0), rand(8, 9.5) * k); // deep, with some air under it: it comes up about waist high at the baseline
  Object.assign(ball, { x: from.x, y: from.y, z: from.z, vx: v.vx, vy: v.vy, vz: v.vz, state: 'live' });
  // (hits: 1 = it has to bounce, like a serve; 3 = it can be taken out of the air)
  Object.assign(rally, { lastHitter: 'A', bounces: 0, hits: SHOTS[s.type].air ? 3 : 1, smash: false });
  train.cur = { ...s, fedAt: clock, hit: false, air: false, smash: false };
  trail.material.color.setHex(TRAIL_COLOR);
  machine.kick = 1;
  playAt('machine', 1, from.x, from.y, from.z, 0.6);
  planPlayer();
}

// every frame of a warm-up that isn't paused
function trainTick() {
  if (train.done) return;
  if (clock >= train.drillAt) {
    train.drillAt = Infinity;
    if (train.drill + 1 < DRILLS.length) beginDrill(train.drill + 1);
    else finishTraining();
    return;
  }
  const c = train.cur;
  if (c && ball.state === 'live' && clock - c.fedAt > 7) trainResult('miss', 'Missed it'); // (stuck somewhere)
  if (!train.next) return;
  if (!train.cued && clock >= train.feedAt - 0.55) {
    train.cued = true; // the lamp goes orange and it beeps: here it comes
    chime(700, 0.07, 0.12);
  }
  if (clock >= train.feedAt && Math.abs(machine.pos.z - machine.goalZ) < 0.02) feedBall();
}

// the rules of a warm-up, in place of rules(): no points, each ball is marked
function trainRules(ev) {
  const c = train.cur;
  if (!c) return;
  const netted = ev.cross && Math.abs(ball.x) < NET_POST_X + 0.05 && ball.y - BALL_R < netHeightAt(ball.x);
  if (rally.lastHitter === 'A') {
    // the machine's ball, on its way to you
    if (netted || (ev.bounce && ball.z < 0)) {
      // a dud (it shouldn't happen): the same ball again, not counted
      train.cur = null;
      ball.state = 'hidden';
      queueBall(1, { type: c.type, side: c.side, wide: c.wide });
      return;
    }
    if (ev.bounce) rally.bounces++;
    // twice on the ground, into the fence, or well past you: gone
    if (ev.fence || rally.bounces >= 2 || (ball.vz > 0 && ball.z > player.pos.z + 1.5)) {
      trainResult('miss', train.streak <= -2 ? 'Missed it · swing through the ball' : 'Missed it');
    }
    return;
  }
  // yours, on its way back
  if (netted) {
    ball.z = BALL_R + 0.02;
    ball.vz = 0.4;
    ball.vx *= 0.3;
    ball.vy = Math.min(0, ball.vy);
    netSound();
    trainResult('miss', c.type === 'dink' ? 'Into the net · lift it a little' : 'Into the net');
    return;
  }
  if (ev.fence) {
    trainResult('miss', 'Out · too long');
    return;
  }
  if (!ev.bounce) return;
  if (ball.z > 0) {
    trainResult('miss', 'Short of the net');
    return;
  }
  // where it landed
  const depth = -ball.z;
  const [near, far] = SHOTS[c.type].zone;
  let kind = 'in';
  let text = 'In';
  if (!inBounds(ball)) {
    kind = 'miss';
    text = Math.abs(ball.x) > HALF_W + BALL_R ? 'Out · wide' : c.type === 'dink' ? 'Out · much softer' : 'Out · too long';
  } else if (c.type === 'smash') {
    if (c.smash) kind = 'target';
    else text = 'In · paddle up, swing down harder';
  } else if (c.type === 'volley' && !c.air) text = 'In · take it before it bounces';
  else if (depth >= near && depth <= far) kind = 'target';
  else if (c.type === 'dink') text = 'In · softer, drop it shorter';
  else if (c.type === 'drive') text = 'In · swing harder, hit it deeper';
  else text = 'In · punch it deeper';
  landMark.position.x = ball.x;
  landMark.position.z = ball.z;
  landMark.material.color.setHex(kind === 'target' ? 0x2bd47d : kind === 'in' ? 0xffcc33 : 0xff5a5a);
  landMark.material.opacity = 0.95;
  landMark.visible = true;
  trainResult(kind, text);
}

// from playerHit: the ball in play was hit
function trainOnHit(smash, inAir) {
  const c = train.cur;
  if (!c) return;
  Object.assign(c, { hit: true, air: inAir, smash, fedAt: clock }); // (fedAt: the 7 seconds start again)
  train.top = Math.max(train.top, ctrl.swingPeak);
}

// a call with a word on what to change ('In · swing harder, hit it deeper'), as the toast has it
function call(text) {
  const [said, tip = ''] = text.split(' · ');
  return [said, 1300, tip && `${tip[0].toUpperCase()}${tip.slice(1)}`];
}

// the ball in play is done with: mark it, say so, and line up the next one (or the next drill)
function trainResult(kind, text) {
  if (!train.cur) return;
  const d = DRILLS[train.drill];
  train.cur = null;
  ball.state = 'dead'; // it rolls on until the next one is fired
  player.plan = null;
  marker.visible = false;
  train.results.push(kind);
  train.ball++;
  train.balls++;
  if (kind !== 'miss') train.inCount++;
  if (kind === 'target') {
    train.target++;
    train.streak = Math.max(0, train.streak) + 1;
    venue.cheer = clamp(0.25 + train.streak * 0.1, 0.25, 0.8); // (indoors, the crowd likes it)
    text = train.streak >= 3 ? `On target · ${train.streak} in a row!` : 'On target!';
    chime(880, 0.1, 0.18);
    chime(1320, 0.16, 0.16, 0.08);
  } else {
    train.streak = Math.min(0, train.streak) - 1; // below zero: balls since the last one on target
    if (kind === 'in') chime(620, 0.1, 0.13);
    else chime(200, 0.16, 0.14);
  }
  toast(...call(text));
  renderTrain();
  sendTrainScore(text);
  if (train.ball >= d.n) {
    // the drill is done: how it went, then the next
    zoneBox.visible = false;
    train.drillAt = clock + 2.2;
    const hit = train.results.filter((r) => r !== 'miss').length;
    const on = train.results.filter((r) => r === 'target').length;
    setTimeout(() => {
      if (train.on && phase === 'play' && train.drillAt < Infinity) banner(`${on} of ${d.n} on target`, hit > on ? `${d.name}: ${hit} went in` : d.name, 1300);
    }, 700);
  } else queueBall(assist.feedGap);
}

// the paddle is back after a pause: the ball that was cut off comes again
function trainResume() {
  if (train.done) return;
  const d = DRILLS[train.drill];
  renderTrain();
  banner('Back on!', d.name, 1800);
  if (train.ball >= d.n) train.drillAt = clock + 1;
  else queueBall(2.5);
}

// N: on to the next drill (the balls left in this one aren't counted)
function skipDrill() {
  if (!train.on || phase !== 'play' || train.done || paused()) return;
  train.cur = train.next = null;
  train.feedAt = Infinity;
  ball.state = 'hidden';
  player.plan = null;
  if (train.drill + 1 < DRILLS.length) beginDrill(train.drill + 1);
  else finishTraining();
}

const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function finishTraining() {
  train.done = true;
  train.endAt = clock;
  train.cur = train.next = null;
  train.feedAt = train.drillAt = Infinity;
  zoneBox.visible = false;
  // (match.over: a hard swing, or R, starts it again, as after a match)
  match.over = true;
  match.overAt = clock;
  setStance(0);
  clearBanner();
  sfxWin(true);
  resultSoon(0.4);
  renderTrain();
  sendTrainScore('Warm-up done!', true);
}

// the phone's score card: balls in, out of balls fired
function sendTrainScore(msg, over = false) {
  send({ t: 'score', you: train.inCount, cpu: train.balls, msg: train.done ? msg : `${DRILLS[train.drill].name} · ${msg}`, over, opp: 'BALLS' });
}

// the drill panel at the top: which drill, a dot for every ball of it, and the totals
function renderTrain() {
  const d = DRILLS[train.drill];
  $('trStep').textContent = `Drill ${train.drill + 1} of ${DRILLS.length}`;
  $('trName').textContent = d.name;
  $('trTip').textContent = d.tip;
  let dots = '';
  for (let i = 0; i < d.n; i++) dots += `<i class="${train.results[i] || (i === train.results.length && !train.done ? 'now' : '')}"></i>`;
  $('trDots').innerHTML = dots;
  renderTrainStats();
  venue.msg = train.done ? 'WARM-UP DONE' : d.name.toUpperCase();
  updateBoard();
}
function renderTrainStats() {
  const t = (train.done ? train.endAt : clock) - train.startAt;
  $('trStats').textContent = `${train.target} on target, ${train.inCount} of ${train.balls} in, ${mmss(Math.max(0, t))}`;
}

const _aim = new THREE.Vector3();
function drawMachine(dt) {
  const m = machine;
  // it rolls up and back between drills, and fires only once it has stopped
  const dz = m.goalZ - m.pos.z;
  m.pos.z += clamp(dz, -3.4 * dt, 3.4 * dt);
  m.kick *= Math.exp(-dt * 9);
  m.group.position.set(m.pos.x, 0, m.pos.z - m.kick * 0.07);
  // the barrel follows you, a little up
  _aim.set(player.pos.x - m.pos.x, 0, player.pos.z - m.pos.z);
  m.head.rotation.y += (Math.atan2(_aim.x, _aim.z) - m.head.rotation.y) * (1 - Math.exp(-dt * 6));
  const tilt = train.next && train.next.type === 'smash' ? 0.9 : 0.3;
  m.head.rotation.x += (-tilt - m.head.rotation.x) * (1 - Math.exp(-dt * 6));
  m.lamp.material.color.setHex(train.next && train.cued ? 0xff7a1a : 0x2bd47d);
  // the green breathes a little, and the ring where your ball landed fades
  zoneMesh.material.opacity = 0.42 + 0.08 * Math.sin(clock * 3); // (strong: up at the net you see it through the net)
  if (landMark.visible) {
    landMark.material.opacity -= dt * 0.7;
    if (landMark.material.opacity <= 0) landMark.visible = false;
  }
}

// ---------------------------------------------------------------- per-frame updates
function moveToward(pos, target, maxStep) {
  const d = target.clone().sub(pos);
  d.y = 0;
  const len = d.length();
  if (len > maxStep) d.multiplyScalar(maxStep / len);
  pos.add(d);
}

// smooth, acceleration-limited movement for the player (comfortable in first person)
const _desired = new THREE.Vector3();
const _dv = new THREE.Vector3();
function steer(actor, target, maxSpeed, accel, dt) {
  _desired.set(0, 0, 0);
  if (target) {
    _desired.subVectors(target, actor.pos);
    _desired.y = 0;
    _desired.multiplyScalar(5);
    if (_desired.length() > maxSpeed) _desired.setLength(maxSpeed);
  }
  _dv.subVectors(_desired, actor.vel);
  const maxDv = accel * dt;
  if (_dv.length() > maxDv) _dv.setLength(maxDv);
  actor.vel.add(_dv);
  actor.pos.addScaledVector(actor.vel, dt);
}

// pose both arms and the paddle; returns the paddle shoulder in world space.
// crouch 0 .. 1 bends the knees: the whole body goes down and the legs get shorter, feet on the ground.
const _pose = { elbow: new THREE.Vector3(), hand: new THREE.Vector3(), paddle: new THREE.Vector3(), rho: 0 };
const _l = new THREE.Vector3();
const _org = new THREE.Vector3();
const _w = Array.from({ length: 6 }, () => new THREE.Vector3());
const LEG_LEN = 0.76; // the avatar's leg capsule, hip at 0.80 down to the sole at 0.04
// k: how far out the arm is (0 .. 1) when it is known, off: where the hand really is (see armPose)
function drawBody(actor, rig, mirror, dirLocal, extend, paddleQuat, outPaddle, lift = null, crouch = 0, k = null, off = null) {
  const av = actor.avatar;
  const s = rig.s;
  const bend = clamp(crouch, 0, 1) * CROUCH_DROP; // in the avatar's own units (before the height scale)
  actor.drop = bend * s;
  const org = _org.set(actor.pos.x, actor.pos.y - actor.drop, actor.pos.z);
  av.group.position.copy(org);
  for (const leg of av.legs) {
    leg.scale.y = 1 - bend / LEG_LEN;
    leg.position.y = 0.42 + bend / 2;
  }
  armPose(dirLocal, rig, extend, _pose, lift, k, off);
  const sh = toWorld(rig.shoulder, org, mirror, _w[0]);
  const el = toWorld(_l.copy(rig.shoulder).add(_pose.elbow), org, mirror, _w[1]);
  const hd = toWorld(_l.copy(rig.shoulder).add(_pose.hand), org, mirror, _w[2]);
  placeArm(av.arm, sh, el, hd);
  av.paddle.position.copy(hd);
  av.paddle.quaternion.copy(paddleQuat);
  if (outPaddle) toWorld(_l.copy(rig.shoulder).add(_pose.paddle), org, mirror, outPaddle);
  // the other arm hangs relaxed with the hand in front of the body
  _l.set(-rig.shoulder.x, rig.shoulder.y, 0);
  const osh = toWorld(_l, org, mirror, _w[3]);
  _l.x -= rig.hand * 0.05 * s;
  _l.y -= 0.27 * s;
  _l.z -= 0.07 * s;
  const oel = toWorld(_l, org, mirror, _w[4]);
  _l.x += rig.hand * 0.1 * s;
  _l.y -= 0.04 * s;
  _l.z -= 0.24 * s;
  const ohd = toWorld(_l, org, mirror, _w[5]);
  placeArm(av.off, osh, oel, ohd);
  return sh;
}

const playerShoulderW = new THREE.Vector3();
const _paddleW = new THREE.Vector3();
const _rel = new THREE.Vector3();
const _relPrev = new THREE.Vector3();
const _posVel = new THREE.Vector3();
const _home = new THREE.Vector3();
function updatePlayer(dt) {
  if (phase === 'play') {
    let target = null;
    if (ball.state === 'held' && match.server === 'P') target = null; // stay at the serve spot
    else if (player.plan && player.plan.target) target = player.plan.target;
    else if (ball.state === 'held' && player.stance === 0) target = player.spot; // waiting for their serve
    else target = _home.set(player.pos.x * 0.6, 0, STANCES[player.stance].z);
    steer(player, target, PLAYER_SPEED, PLAYER_ACCEL, dt);
  }

  // How far out the arm is: measured by a phone with an accelerometer; the mouse holds it out as the
  // plan expects (further on a fast swing). A phone without one: guessed from where it points, raised
  // overhead when tipped back past vertical (`lift`).
  let k = null;
  if (ctrl.source === 'phone' && ctrl.reachLive) k = ctrl.reach + (1 - ctrl.reach) * ctrl.swingStraight;
  else if (ctrl.source === 'mouse') k = PLAN_EXTEND + (1 - PLAN_EXTEND) * ctrl.extend;
  ctrl.handK = k;
  trackHand(dt, ctrl.source === 'phone' && ctrl.reachLive ? k : null); // and where the hand really is
  const lift = ctrl.source === 'none' || k != null ? null : ctrl.lift;
  // paddle pointing down bends your knees (not while calibrating: the sweep measures the arm alone)
  const crouchTarget = phase === 'setup' ? 0 : crouchFor(Math.asin(clamp(ctrl.dir.y, -1, 1)));
  ctrl.crouch += (crouchTarget - ctrl.crouch) * (1 - Math.exp(-dt * 8));
  playerShoulderW.copy(drawBody(player, rigP, false, ctrl.dir, ctrl.extend, ctrl.qPaddle, _paddleW, lift, ctrl.crouch, k, ctrl.handOff));
  paddlePrev.copy(paddleNow);
  paddleNow.copy(_paddleW);

  // Swing speed (m/s at the paddle head). With a phone it comes from the gyroscope, so it is the swing
  // you actually make: the arm model can move the paddle quickly on screen (tucking it in, raising it
  // overhead) while you barely move. Mouse, or a phone that reports no rotation rate: the paddle's
  // movement relative to the body (bending the knees doesn't count).
  _rel.subVectors(_paddleW, player.pos);
  _rel.y += player.drop;
  _posVel.subVectors(_rel, _relPrev).divideScalar(Math.max(dt, 1e-3));
  _relPrev.copy(_rel);
  if (_posVel.length() < 60) ctrl.vel.lerp(_posVel, 1 - Math.exp(-dt * 25));
  if (clock < ctrl.settle) ctrl.vel.set(0, 0, 0); // (it jumps to where the mouse is, and hit the first serve on its way)
  const gyroOk = ctrl.source === 'phone' && ctrl.gyroSeen;
  ctrl.swingSpeed = gyroOk ? ctrl.gyroSpeed * (ctrl.armLen + rigP.reach) * ctrl.gainYaw : ctrl.vel.length();
  ctrl.swingPeak = Math.max(ctrl.swingSpeed, ctrl.swingPeak * Math.exp(-dt * 7));
  if (ctrl.swingSpeed >= SWING_MIN) ctrl.swingAt = clock;
  // fast swings straighten the arm, it relaxes back when you slow down
  const ext = clamp(ctrl.swingSpeed / 9, 0, 1);
  ctrl.extend += (ext - ctrl.extend) * (1 - Math.exp(-dt * (ext > ctrl.extend ? 18 : 4)));

  if (ctrl.sweeping) addSweepPoint(paddleNow);
  reachSphere.position.copy(playerShoulderW);
  reachSphere.scale.setScalar(rigP.upper + rigP.fore + rigP.reach);
}

const _cpuHome = new THREE.Vector3();
const _cpuReach = new THREE.Vector3();
const _tmpB = new THREE.Vector3();
function updateCpu(dt) {
  let target;
  if (ball.state === 'held' && match.server === 'A') target = null;
  else if (cpu.plan && cpu.plan.target) target = cpu.plan.target;
  else target = _cpuHome.set(cpu.pos.x * 0.6 + (ball.x || 0) * 0.15, 0, -5.6);
  if (target) moveToward(cpu.pos, target, assist.aiSpeed * dt);

  // hit when the ball arrives at the planned contact: after it bounces, or a smash before it does
  if (cpu.plan && cpu.plan.contact && !cpu.plan.leave && ball.state === 'live' && rally.lastHitter === 'P' && ball.z < 0) {
    const reachPoint = toWorld(rigA.shoulder, cpu.pos, true, _cpuReach);
    _tmpB.set(ball.x, ball.y, ball.z);
    const dBall = _tmpB.distanceTo(cpu.plan.contact);
    const canReach = _tmpB.distanceTo(reachPoint) < rigA.upper + rigA.fore + rigA.reach + 0.45;
    if (cpu.plan.over) {
      // a smash it can't get to after all: it plays the ball off the bounce instead
      if (rally.bounces > 0 || (dBall < 0.35 && !canReach)) planCpu(false);
      else if (dBall < 0.35) {
        if (cpu.plan.whiff) cpu.plan.leave = true;
        else cpuHit(true);
      }
    } else if (dBall < 0.35 && rally.bounces >= 1) {
      if (canReach && !cpu.plan.whiff) cpuHit();
      else cpu.plan.leave = true;
    }
  }
}

const _cpuWant = new THREE.Vector3();
const _cpuLocal = new THREE.Vector3();
const _cpuQ = new THREE.Quaternion();
const _cpuSh = new THREE.Vector3();
function drawCpu(dt) {
  const sh = toWorld(rigA.shoulder, cpu.pos, true, _cpuSh);
  // waiting: paddle low in front. Going to smash a high ball: paddle up, cocked back over its head.
  if (cpu.plan && cpu.plan.over && !cpu.plan.leave) _cpuWant.set(-0.12, 0.93, -0.35).normalize();
  else _cpuWant.set(-0.35, -0.8, 0.45).normalize();
  if (ball.state === 'live' && rally.lastHitter === 'P' && ball.z < 0) {
    _tmpB.set(ball.x, ball.y, ball.z).sub(sh);
    if (_tmpB.length() < 2.6) _cpuWant.copy(_tmpB).normalize();
  }
  if (cpu.swingT > 0) {
    cpu.swingT -= dt;
    // follow-through: across and up, or a smash whipped down toward you
    if (cpu.swingOver) _cpuWant.set(0.4, -0.55, 0.75).normalize();
    else _cpuWant.set(0.6, 0.35, 0.7).normalize();
  }
  cpu.armDir.lerp(_cpuWant, 1 - Math.exp(-dt * 14)).normalize();
  _cpuLocal.set(-cpu.armDir.x, cpu.armDir.y, -cpu.armDir.z);
  basisQuat(cpu.armDir, AXIS_Z, _cpuQ);
  drawBody(cpu, rigA, true, _cpuLocal, cpu.swingT > 0 ? 1 : 0.5, _cpuQ, null);
}

// where the server holds the ball: a comfortable forehand spot about 0.8 m up
const _serveL = new THREE.Vector3();
const _serveW = new THREE.Vector3();
function servePoint(actor, rig, table, mirror) {
  const off = reachOffset(table, 'fore', 0.8 - rig.shoulder.y);
  _serveL.copy(rig.shoulder).add(off);
  return toWorld(_serveL, actor.pos, mirror, _serveW);
}

const trailPts = [];
function updateBallVisuals(dt) {
  if (ball.state === 'held') {
    const sp = match.server === 'P' ? servePoint(player, rigP, tableP, false) : servePoint(cpu, rigA, tableA, true);
    ball.x = sp.x;
    ball.y = sp.y + Math.sin(clock * 3) * 0.03;
    ball.z = sp.z;
  }
  ballMesh.visible = ball.state !== 'hidden';
  // online: ballFix eases the drawn ball onto the path the other desktop sent, instead of a jump
  if (ball.state !== 'live' && ball.state !== 'dead') ballFix.set(0, 0, 0);
  ballMesh.position.set(ball.x, ball.y, ball.z).add(ballFix);
  // true size up close, a bit larger far away so it stays readable on a TV
  const camDist = camera.position.distanceTo(ballMesh.position);
  ballMesh.scale.setScalar(clamp(1 + ((camDist - 2) / 8) * 0.9, 1, 1.9));
  spinBall(dt);

  trailPts.unshift(ballMesh.position.x, ballMesh.position.y, ballMesh.position.z);
  trailPts.length = TRAIL_N * 3;
  const arr = trailGeo.attributes.position.array;
  for (let i = 0; i < TRAIL_N * 3; i++) arr[i] = trailPts[i] ?? trailPts[i % 3];
  trailGeo.attributes.position.needsUpdate = true;
  trail.visible = ball.state === 'live';

  const landing = player.plan && player.plan.landing;
  if (landing && ball.state === 'live' && rally.bounces === 0) {
    marker.visible = true;
    marker.position.x = landing.x;
    marker.position.z = landing.z;
    marker.material.color.set(landing.out ? 0xff4d4d : 0xffee55);
  } else marker.visible = false;
}

// hit guide: where (the ring) and when (the closing ring + countdown) to meet the ball.
// The rings are drawn on screen at a steady size: in 3D they would fill the view, the spot is
// only about a metre from your eyes.
const _cue = new THREE.Vector3();
const _cueTarget = new THREE.Vector3();
let guideDom = null;
let guideClass = 'hidden';
let guideText = '';
function showGuide(cls, text, at, sizePx, approachK, approachAlpha) {
  if (!guideDom) {
    const root = $('guide');
    guideDom = { root, cue: root.querySelector('.cue'), approach: root.querySelector('.approach') };
  }
  if (cls !== guideClass) guideDom.root.className = cls;
  guideClass = cls;
  if (cls === 'hidden') return;
  if (text !== guideText || cls !== guideDom.cls) {
    guideDom.cue.textContent = text;
    if (text.length !== guideText.length || cls !== guideDom.cls) guideDom.half = guideDom.cue.offsetWidth / 2 + 12; // (measured only when it may have changed)
    guideDom.cls = cls;
  }
  guideText = text;
  // follow the spot on screen, kept inside the edges (bottom centre if it is behind you)
  const w = window.innerWidth;
  const h = window.innerHeight;
  _cue.copy(at).project(camera);
  const behind = _cue.z > 1;
  const x = behind ? w / 2 : clamp(((_cue.x + 1) / 2) * w, 50, w - 50);
  const y = behind ? h - 60 : clamp(((1 - _cue.y) / 2) * h, 100, h - 50);
  const st = guideDom.root.style;
  st.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
  st.setProperty('--size', `${Math.round(sizePx)}px`);
  const side = Math.round(clamp(x, guideDom.half, Math.max(guideDom.half, w - guideDom.half)) - x);
  if (side !== guideDom.side) st.setProperty('--side', `${(guideDom.side = side)}px`);
  if (approachK != null) {
    guideDom.approach.style.transform = `scale(${approachK.toFixed(3)})`;
    guideDom.approach.style.opacity = approachAlpha.toFixed(2);
  }
}

function updateGuide() {
  const plan = player.plan;
  const incoming = ball.state === 'live' && rally.lastHitter === 'A';
  let target = null;
  let tc = Infinity; // seconds until the ball reaches the target
  if (guide.on && phase === 'play') {
    if (ball.state === 'held' && match.server === 'P') target = _cueTarget.set(ball.x, ball.y, ball.z);
    else if (incoming && plan && plan.contact && clock - plan.at < 0.25) {
      target = _cueTarget.copy(plan.contact);
      tc = plan.at - clock;
    }
  }

  // the ball glows while it is close enough to hit
  const glow = guide.on && incoming && ball.z > -0.05 && paddleNow.distanceTo(_cue.set(ball.x, ball.y, ball.z)) <= zone.r;
  ballMesh.material.emissive.setHex(glow ? 0x8cff1a : BALL_EMISSIVE);

  guideStem.visible = guideFoot.visible = !!target;
  if (!target) {
    if (guide.on && phase === 'play' && incoming && plan && plan.out && rally.bounces === 0 && plan.landing) {
      showGuide('on out', 'Out! Let it go', _cue.set(plan.landing.x, 0.3, plan.landing.z), 60);
    } else showGuide('hidden');
    return;
  }
  guideStem.position.set(target.x, 0.02, target.z);
  guideStem.scale.set(1, Math.max(0.01, target.y - 0.02), 1);
  guideFoot.position.set(target.x, 0.02, target.z);

  const serve = tc === Infinity;
  const now = Math.abs(tc) <= 0.12;
  const ready = paddleNow.distanceTo(target) <= zone.r * 0.5; // your paddle is on the spot
  const approach = !serve && tc > 0 && tc < 1.6;
  const over = !serve && plan.kind === 'over'; // above your head: paddle up, then smash it
  let cls = 'on';
  if (now) cls += ' now';
  else if (ready) cls += ' ready';
  if (serve) cls += ' serve';
  if (over) cls += ' smash';
  if (!approach) cls += ' noapproach';
  let text = serve ? 'Swing to serve' : now ? (over ? 'SMASH!' : 'SWING!') : tc > 0 ? `${over ? 'Paddle up ' : ''}${tc.toFixed(1)}` : '';
  // a high ball you could smash from further up the court
  if (!serve && !now && plan.stepHint && player.stance === 0 && rally.bounces === 0) text = 'Step in to smash it';
  const size = clamp(110 / Math.max(0.3, camera.position.distanceTo(target)), 46, 92); // a little bigger when close
  showGuide(cls, text, target, size, approach ? 1 + clamp(tc / 1.2, 0, 1) * 1.7 : null, clamp((1.6 - tc) / 0.4, 0, 1));
}

function setGuide(on) {
  guide.on = on;
  localStorage.setItem('pb-guide', on ? 'on' : 'off');
  syncOptions();
  echo(on ? 'Hit guide on' : 'Hit guide off', on ? 'The ring shows where to meet the ball, the count when' : '');
  send({ t: 'guide-state', on });
}

// hit zone size: Large .. Tiny (see HIT_ZONES)
function setZone(z) {
  if (!z) return;
  zone = z;
  localStorage.setItem(ZONE_KEY, z.id);
  syncOptions();
  echo(`Hit zone: ${z.name}`, `Swing within ${Math.round(z.r * 100)} cm of the ball${z.bodyR ? ', or as it reaches your chest' : ''}`);
  send({ t: 'zone-state', zone: z.id });
}
function stepZone(dir) {
  // dir +1 = smaller, -1 = bigger
  const i = HIT_ZONES.indexOf(zone);
  setZone(HIT_ZONES[clamp(i + dir, 0, HIT_ZONES.length - 1)]);
}

// view: Normal .. Widest (see VIEW_WIDTHS). The camera eases into the new width.
function setViewWidth(w) {
  if (!w) return;
  viewWidth = w;
  localStorage.setItem(VIEW_KEY, w.id);
  syncOptions();
  echo(`View: ${w.name}`);
  send({ t: 'view-state', view: w.id });
}
// where you see it from: your own eyes, or behind you
function setCamera(mode) {
  view.mode = mode;
  syncOptions();
  echo(mode === 'pov' ? 'Through your eyes' : 'From behind you');
}
function stepViewWidth(dir) {
  // dir +1 = wider, -1 = narrower
  const i = VIEW_WIDTHS.indexOf(viewWidth);
  setViewWidth(VIEW_WIDTHS[clamp(i + dir, 0, VIEW_WIDTHS.length - 1)]);
}

// ---------------------------------------------------------------- across the net
// On the start screen, and after a match, the court is the picture and the words are laid over the left of
// it. Whoever you point at comes up to the net and the other one waits further back: the computer keeps a
// ball up on its paddle, a friend waves theirs, the ball machine throws one past you. Then the camera goes
// back to your end ('hand'), where the code to scan comes up on your paddle, and they go back to theirs.
const SPOTS = {
  front: new THREE.Vector3(0.55, 0, -2.75),
  behind: { cpu: new THREE.Vector3(2.05, 0, -5.9), machine: new THREE.Vector3(2.15, 0, -5.7) },
  aside: { cpu: new THREE.Vector3(4.7, 0, -5.4), machine: new THREE.Vector3(5.2, 0, -5) },
  home: { cpu: new THREE.Vector3(-1.5, 0, -HALF_L + 0.5), machine: new THREE.Vector3(0, 0, SHOTS.drive.mz) },
};
const stage = {
  set: false, // everyone has a place (the first time, they are simply there)
  t: 0, // s, for what they do while they wait
  cpu: { pos: cpu.pos, vel: new THREE.Vector3() },
  machine: { pos: machine.pos, vel: new THREE.Vector3() },
  dir: new THREE.Vector3(-0.9, 0, 0.4).normalize(), // the paddle: where it points, the way its face looks...
  face: new THREE.Vector3(0, 1, 0.25).normalize(),
  k: 0.6, // ...and how far out the arm is
};
// who it is: pointed at while you pick, picked, or just played
function stageWho() {
  if (screenNow === 'result' && result) return result.who;
  if (screenNow === 'menu') return lobby.step === 'pick' ? lobby.who : lobby.step;
  return train.on ? 'train' : net.state !== 'off' || lobby.step === 'friend' ? 'friend' : 'cpu';
}
// which picture is behind the words: 'net', 'hand', or none (you're setting up, or playing)
function stageView() {
  if (screenNow === 'result') return 'net';
  if (screenNow !== 'menu') return null;
  const scan = lobby.step === 'cpu' || lobby.step === 'train' || (lobby.step === 'friend' && net.state !== 'off');
  return scan && ctrl.source === 'none' ? 'hand' : 'net';
}
const _stDir = new THREE.Vector3();
const _stFace = new THREE.Vector3();
const _stLocal = new THREE.Vector3();
const _stQ = new THREE.Quaternion();
const _stPaddle = new THREE.Vector3();
function drawStage(dt, v) {
  const who = stageWho();
  const up = who === 'train' ? 'machine' : 'cpu'; // the one at the net
  const still = calm.matches;
  stage.t += dt;
  for (const k of ['cpu', 'machine']) {
    const to = v === 'hand' ? (k === up ? SPOTS.home[k] : SPOTS.aside[k]) : k === up ? SPOTS.front : SPOTS.behind[k];
    if (!stage.set || still) {
      stage[k].pos.copy(to);
      stage[k].vel.set(0, 0, 0);
    } else steer(stage[k], to, 5, 16, dt);
  }
  stage.set = true;
  const there = stage[up].pos.distanceTo(SPOTS.front) < 0.4;
  let shown = false; // the ball

  // the one with the paddle
  if (vsPeer() && net.remote) drawRemote(dt, true); // a friend you're playing: as they really hold it
  else {
    const t = still ? 0.6 : stage.t;
    let k = 0.6;
    if (screenNow === 'result' && who !== 'train') {
      // a paddle held out over the net, for you to tap; or up in the air, if they won
      if (result.won) _stDir.set(-0.3, 0.32 + 0.1 * Math.max(0, Math.sin(t * 7)) * (t % 3 < 0.9 ? 1 : 0), 1);
      else _stDir.set(-0.35, 1, 0.25 + 0.12 * Math.sin(t * 6));
      _stFace.set(result.won ? 0.9 : 0, 0, result.won ? 0.3 : 1);
      k = 0.85;
    } else if (who === 'friend') {
      // over here! (a few waves, then a rest)
      const wave = t % 3.4 < 1.9 ? Math.sin((t % 3.4) * 9.9) : 0;
      _stDir.set(-0.5 + 0.42 * (still ? 0 : wave), 1, 0.3);
      _stFace.set(0, 0, 1);
      k = 0.9;
    } else if (who === 'cpu') {
      _stDir.set(-0.92, 0, 0.4);
      _stFace.set(0, 1, 0.22);
      k = 0.62;
    } else {
      _stDir.set(-0.35, -0.8, 0.45); // at rest
      _stFace.set(0, 0, 1);
      k = 0.5;
    }
    const e = still ? 1 : 1 - Math.exp(-dt * 12);
    stage.dir.lerp(_stDir.normalize(), e).normalize();
    stage.face.lerp(_stFace.normalize(), e).normalize();
    stage.k += (k - stage.k) * e;
    basisQuat(stage.dir, stage.face, _stQ);
    // the ball it keeps up: each time a little higher or lower than the last. The paddle gives with it
    let dip = 0;
    let high = 0;
    if (who === 'cpu' && screenNow !== 'result' && v === 'net') {
      const beat = 0.62;
      const n = Math.floor(t / beat);
      const f = t / beat - n;
      const top = still ? 0.3 : 0.4 + 0.09 * Math.sin(n * 2.4);
      dip = still ? 0 : -0.035 * Math.exp(-((Math.min(f, 1 - f) / 0.12) ** 2));
      high = 4 * top * f * (1 - f);
      shown = there;
    }
    _stLocal.set(-stage.dir.x, stage.dir.y, -stage.dir.z);
    drawBody(cpu, rigA, true, _stLocal, 0.5, _stQ, _stPaddle, null, 0, stage.k, _stFace.set(0, dip, 0));
    if (shown) Object.assign(ball, { x: _stPaddle.x, y: _stPaddle.y + BALL_R + 0.012 + high, z: _stPaddle.z + 0.01 });
    cpu.armDir.copy(stage.dir);
  }

  // the machine: its barrel looks about, and now and then it throws one over the net, past you
  const m = machine;
  const every = 2.6;
  const f = (stage.t % every) - 0.9;
  const throws = who === 'train' && v === 'net' && there && !still;
  m.kick = throws && f > 0 ? Math.exp(-f * 9) : 0;
  m.group.position.set(m.pos.x, 0, m.pos.z - m.kick * 0.07);
  m.head.rotation.y = still ? 0.2 : throws ? 0.2 : 0.35 * Math.sin(stage.t * 0.9);
  m.head.rotation.x = -0.3;
  m.lamp.material.color.setHex(throws && f > -0.5 && f < 0 ? 0xff7a1a : 0x2bd47d);
  if (throws && f > 0 && f < 1.05) {
    shown = true;
    Object.assign(ball, { x: m.pos.x + 0.1 + 1.1 * f, y: MUZZLE_Y + 0.1 + 4.6 * f - (G / 2) * f * f, z: m.pos.z + MUZZLE_Z + 4.4 * f });
  }
  ball.state = shown ? 'shown' : 'hidden';
}

// ---------------------------------------------------------------- camera
const _eye = new THREE.Vector3();
const _want = new THREE.Vector3();
const _toBall = new THREE.Vector3();
const lookDir = new THREE.Vector3(0, -0.24, -1).normalize();
const calm = matchMedia('(prefers-reduced-motion: reduce)');
// The words sit beside the picture, or on a narrow screen under it (as in index.html). So whoever it's of
// stands to the side, or higher up: the picture is moved over by that much of the screen ('lens').
const narrow = matchMedia('(max-width: 820px), (max-aspect-ratio: 1/1)');
const lens = { x: 0, y: 0, w: 0, h: 0 };
function setLens(x, y) {
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (Math.abs(x) < 5e-4 && Math.abs(y) < 5e-4) x = y = 0;
  if (x === lens.x && y === lens.y && w === lens.w && h === lens.h) return;
  Object.assign(lens, { x, y, w, h });
  if (x || y) camera.setViewOffset(w, h, -x * w, y * h, w, h);
  else camera.clearViewOffset();
}
// From one of these views to the next in one smooth move: where the camera was, and how far along it is
const GLIDE = 0.8; // s
const glide = { view: '', from: '', t: 1, pos: new THREE.Vector3(), q: new THREE.Quaternion(), fov: 0, x: 0, y: 0 };
const _goalP = new THREE.Vector3();
const _goalQ = new THREE.Quaternion();
function updateCamera(dt) {
  const k = 1 - Math.exp(-dt * 3);
  const st = stageView(); // the start screen, or how a match ended: the court behind the words
  const pov = !st && phase !== 'setup' && view.mode === 'pov';
  const now = st || (phase === 'setup' ? 'setup' : view.mode);
  if (now !== glide.view) {
    // (V, between your eyes and behind you, is at once: so is everything for those who asked for no motion)
    const cut = !glide.view || calm.matches || (view.mode === now && (glide.view === 'pov' || glide.view === 'chase'));
    Object.assign(glide, { view: now, from: glide.view, t: cut ? 1 : 0, fov: camera.fov, x: lens.x, y: lens.y });
    glide.pos.copy(camera.position);
    glide.q.copy(camera.quaternion);
  }
  // (coming in from outside, your own head and arms are there until the camera is close to them)
  const own = pov && (glide.t > 0.55 || glide.from === 'hand');
  // (nor do you pass through your own back, on the way from where the code was to where you stand now)
  player.avatar.group.visible = !st && !(pov && glide.from === 'hand' && glide.t < 0.9);
  player.avatar.paddle.visible = !st;
  player.avatar.head.visible = !own;
  player.avatar.cap.visible = !own;
  playerBlob.visible = !pov && !st; // your own disc sits right under the camera: a smudge, and no help
  // first person: no arms, just the paddle, so nothing sits between you and the ball
  for (const arm of [player.avatar.arm, player.avatar.off]) for (const m of Object.values(arm)) m.visible = !own && !st;
  let fov = CHASE_FOV + (viewWidth.fov - VIEW_WIDTHS[0].fov) * 0.75;
  let lx = 0;
  let ly = 0;
  if (st === 'net') {
    // up at the net, whoever it is across it, to the right of the words (or above them)
    if (narrow.matches) {
      camera.position.set(0.5, 1.5, 2.3);
      camLook.set(0.42, 1.02, -2.75);
      fov = 46;
      ly = screenNow === 'result' ? 0.24 : 0.2;
    } else {
      const arena = venue.id === 'indoor'; // (its scoreboard hangs higher)
      camera.position.set(0.3, 1.62, 2.5);
      camLook.set(-1.7, arena ? 1.86 : 1.47, -4);
      fov = 44;
      ly = screenNow === 'result' ? (arena ? 0.05 : 0.1) : 0; // (the coffee is along the bottom)
    }
    camera.lookAt(camLook);
  } else if (st === 'hand') {
    // your end, through your eyes, where you will serve from: the paddle with the code on it comes up here
    camera.position.set(player.pos.x, 1.63 * rigP.s, player.pos.z - 0.12 * rigP.s);
    camLook.copy(camera.position).add(lookDir.set(0, -0.24, -1).normalize());
    camera.lookAt(camLook);
    fov = viewWidth.fov;
    if (narrow.matches) ly = 0.12;
    else lx = 0.2;
  } else if (phase === 'setup') {
    if (narrow.matches) ly = 0.16;
    else lx = 0.2;
    // calibration: look over your own shoulder so you can see the arm and the reach you sweep
    const sh = playerShoulderW;
    camera.position.lerp(_want.set(sh.x + 2.2 * ctrl.hand, 2.1, sh.z + 2.6), k);
    camLook.lerp(_toBall.set(sh.x, sh.y - 0.3, sh.z - 0.4), k);
    camera.lookAt(camLook);
  } else if (pov) {
    // first person: eyes in the player's head, turning toward the ball as it comes in
    const s = rigP.s;
    _eye.set(player.pos.x, 1.63 * s - player.drop, player.pos.z - 0.12 * s); // down with you when you bend your knees
    camera.position.copy(_eye);
    _want.set(0, -0.24, -1).normalize();
    // while a ball is on its way, turn partly toward where you will hit it, so the contact spot is in view
    const plan = player.plan;
    let framed = false;
    if (ball.state === 'live' && rally.lastHitter === 'A' && plan && plan.contact && clock - plan.at < 0.3) {
      _toBall.copy(plan.contact).sub(_eye);
      const ahead = clamp((-_toBall.z + 0.1) / 0.4, 0, 1); // only once it is in front of you (you may still be running there)
      if (ahead > 0) {
        _want.lerp(_toBall.normalize(), 0.5 * ahead).normalize();
        framed = true;
      }
    }
    let w = 0;
    if (ball.state === 'held' && match.server === 'P') w = 0.45;
    else if (ball.state === 'live' && rally.lastHitter === 'A') {
      const d = _toBall.set(ball.x, ball.y, ball.z).distanceTo(_eye);
      w = (framed ? 0.5 : 0.7) * clamp((8 - d) / 6, 0, 1); // keep the contact spot in view as the ball comes
    }
    if (w > 0) {
      _toBall.set(ball.x, ball.y, ball.z).sub(_eye).normalize();
      _want.lerp(_toBall, w).normalize();
    }
    // paddle raised above your head for a smash (cocked back: lift): look up at it. When the arm is
    // measured (or the mouse), it also goes up whenever it's held straight out pointing up: then the
    // paddle stays above you, out of view, as it would, and only the smash turns your eyes up.
    const upW = smooth01((paddleNow.y - _eye.y) / 0.5) * 0.7 * (ctrl.handK == null ? 1 : ctrl.lift);
    if (upW > 0) {
      _toBall.copy(paddleNow).sub(_eye).normalize();
      _want.lerp(_toBall, upW).normalize();
    }
    // a high ball coming your way (a pop-up to smash, a lob): look up far enough to keep it on screen.
    // A lower ball is already in view, so the camera does just what it did before.
    let minPitch = -Infinity;
    if (ball.state === 'live' && rally.lastHitter === 'A' && ball.z < _eye.z - 0.5) {
      const elev = Math.atan2(ball.y - _eye.y, Math.hypot(ball.x - _eye.x, ball.z - _eye.z));
      minPitch = elev - ((viewWidth.fov / 2) * D2R - HIGH_BALL_MARGIN);
    }
    const yaw = clamp(Math.atan2(_want.x, -_want.z), -55 * D2R, 55 * D2R);
    const pitch = clamp(Math.max(Math.asin(clamp(_want.y, -1, 1)), minPitch), -60 * D2R, 40 * D2R);
    dirFromYawPitch(yaw, pitch, _want);
    lookDir.lerp(_want, 1 - Math.exp(-dt * 8)).normalize();
    camLook.copy(_eye).add(lookDir);
    camera.lookAt(camLook);
    fov = viewWidth.fov;
  } else {
    // chase view from behind, kept inside the fence
    const z = Math.min(Math.max(player.pos.z, 4) + 4.6, FENCE_Z - 0.8);
    camera.position.lerp(_want.set(player.pos.x * 0.35, 2.9, z), k);
    camLook.lerp(_toBall.set(player.pos.x * 0.15, 0.3, -2.2), k);
    camera.lookAt(camLook);
  }
  if (fx.shake > 0) {
    // a smash shakes the view for a moment
    fx.shake = Math.max(0, fx.shake - dt);
    const a = fx.shake * 0.09;
    camera.position.x += (Math.random() - 0.5) * a;
    camera.position.y += (Math.random() - 0.5) * a;
  }
  if (glide.t < 1 && (st || pov)) {
    glide.t = Math.min(1, glide.t + dt / GLIDE);
    const t = glide.t;
    const e = t < 0.5 ? 4 * t * t * t : 1 - (2 - 2 * t) ** 3 / 2;
    camera.position.lerpVectors(glide.pos, _goalP.copy(camera.position), e);
    camera.quaternion.slerpQuaternions(glide.q, _goalQ.copy(camera.quaternion), e);
    camera.fov = glide.fov + (fov - glide.fov) * e;
    camera.updateProjectionMatrix();
    setLens(glide.x + (lx - glide.x) * e, glide.y + (ly - glide.y) * e);
  } else {
    const e = st || calm.matches ? 1 : 1 - Math.exp(-dt * 6);
    if (Math.abs(camera.fov - fov) > (st ? 1e-3 : 0.05)) {
      camera.fov += (fov - camera.fov) * e;
      camera.updateProjectionMatrix();
    }
    setLens(lens.x + (lx - lens.x) * e, lens.y + (ly - lens.y) * e);
  }
  fadeOwnPaddle(pov);
}

// First person, the paddle pulled in close to your face would fill the screen. There it turns
// see-through, so the ball stays in view (as with something held that close: you see round it).
const FADE_NEAR = 0.3; // m from your eyes: as see-through as it gets (FADE_MIN)...
const FADE_FAR = 0.55; // ...and solid again from here
const FADE_MIN = 0.35;
const _seeThrough = new WeakMap(); // a material (or a mesh's list of them) -> its see-through copy
function seeThroughOf(mat) {
  let s = _seeThrough.get(mat);
  if (!s) {
    s = Array.isArray(mat) ? mat.map((m) => m.clone()) : mat.clone();
    for (const m of [].concat(s)) m.transparent = true;
    _seeThrough.set(mat, s);
  }
  return s;
}
// (only your own paddle: the copies keep the CPU's, which shares its materials, solid)
function fadeOwnPaddle(pov) {
  const a = pov ? FADE_MIN + (1 - FADE_MIN) * smooth01((paddleNow.distanceTo(camera.position) - FADE_NEAR) / (FADE_FAR - FADE_NEAR)) : 1;
  player.avatar.paddle.traverse((o) => {
    if (!o.isMesh) return;
    if (a > 0.999) {
      if (o.userData.solid) o.material = o.userData.solid;
      o.userData.solid = null;
      return;
    }
    if (!o.userData.solid) o.userData.solid = o.material;
    o.material = seeThroughOf(o.userData.solid);
    for (const m of [].concat(o.material)) m.opacity = a;
  });
}

// ---------------------------------------------------------------- the page over the court
const $ = (id) => document.getElementById(id);
// It shows one thing at a time (body[data-screen], see index.html): the start screen ('menu'), setting up
// your phone ('setup'), the match itself ('play'), or how it ended ('result').
let screenNow = 'menu';
function syncScreen() {
  const up = (id) => !$(id).classList.contains('hidden');
  const s = up('lobby') ? 'menu' : up('result') ? 'result' : up('setup') ? 'setup' : 'play';
  if (s === screenNow) return;
  screenNow = s;
  document.body.dataset.screen = s;
  if (s !== 'play') openSettings(false);
  if (s === 'play' || s === 'setup') closeCoffee(); // (it would lie over the court)
  if (s === 'menu') {
    // (the ball, the machine and the rest are where the start screen has them: see drawStage)
    marker.visible = false;
    if (phase !== 'play') player.pos.set(1.5, 0, HALF_L + 0.35);
  }
  applyTrainScene();
  updateBoard();
}
const show = (id) => {
  $(id).classList.remove('hidden');
  syncScreen();
};
const hide = (id) => {
  $(id).classList.add('hidden');
  syncScreen();
};

// What the umpire says, big in the middle. tone: 'you' or 'them', whoever won the point it calls (in their
// colour). look: 'smash', and 'smash theirs' for the other side's, up high, out of the way of the ball.
let bannerTimer = null;
function banner(text, sub = '', ms = 1500, tone = '', look = '') {
  const el = $('banner');
  const line = (tag, said) => Object.assign(document.createElement(tag), { textContent: said });
  el.replaceChildren(line('b', text), ...(sub ? [line('small', sub)] : []));
  el.dataset.tone = tone;
  el.className = `hud show ${look}`;
  clearTimeout(bannerTimer);
  if (ms > 0) bannerTimer = setTimeout(afterBanner, ms);
}
function clearBanner() {
  clearTimeout(bannerTimer);
  $('banner').classList.remove('show');
}
// a new score rolls up into its window, the old one out over the top of it
function roll(el, n) {
  while (el.children.length > 1) el.firstElementChild.remove();
  const old = el.firstElementChild;
  if (old.textContent === String(n)) return;
  const next = Object.assign(document.createElement('span'), { textContent: n });
  el.append(next);
  if (calm.matches || !next.animate) return old.remove();
  const move = { duration: 320, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', fill: 'both' };
  old.animate([{ transform: 'none' }, { transform: 'translateY(-100%)' }], move).onfinish = () => old.remove();
  next.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], move);
}
function updateScore() {
  roll($('youScore'), match.you);
  roll($('cpuScore'), match.cpu);
  $('oppName').textContent = oppName();
  $('youServe').classList.toggle('on', match.server === 'P');
  $('cpuServe').classList.toggle('on', match.server === 'A');
  updateBoard(); // and the one in the scene
}
// where you are on the court (the little one in the corner), and how to move up it until you have once
function showCourt() {
  $('court').dataset.at = player.stance;
  $('courtName').textContent = STANCES[player.stance].name;
  $('courtHint').textContent = stepped || train.on ? '' : ctrl.source === 'mouse' ? 'W or the mouse wheel moves you up.' : 'Swipe up on your phone, or step in, to move up.';
}
// a short word at the bottom, with a smaller line under it if there's more to say
let toastTimer = null;
function toast(text, ms = 1100, sub = '') {
  const el = $('toast');
  el.textContent = text;
  if (sub) el.append(Object.assign(document.createElement('small'), { textContent: sub }));
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
function setSetup(title, text, pct) {
  $('setupTitle').textContent = title;
  $('setupText').innerHTML = text;
  if (pct == null) hide('setupBarWrap');
  else {
    show('setupBarWrap');
    $('setupBar').style.transform = `scaleX(${clamp(pct, 0, 1).toFixed(3)})`;
  }
}
let lastHitSpeed = 0;
let lastHitSmash = false;
const kmh = (v) => `${Math.round(v * 3.6)} km/h`;
function updateStatus() {
  if (train.on && screenNow === 'play') renderTrainStats();
  $('lastHit').textContent = lastHitSpeed ? `${lastHitSmash ? 'Smash' : 'Last swing'} ${kmh(lastHitSpeed)}` : '';
  // A browser lets a page make sound only once you've clicked it or pressed a key: playing from the
  // phone alone, you may never have. Say so, once, as the match starts.
  if (!soundOn() && screenNow === 'play' && !audio.hinted) {
    audio.hinted = true;
    toast('Click or press a key on this screen for sound', 4000);
  }
  const ping = !vsPeer() ? '' : performance.now() - net.lastHeard > 3000 ? 'not answering' : `${Math.round(net.rtt * 1000)} ms away`;
  $('netPing').textContent = ping;
  if (!$('settings').classList.contains('hidden')) {
    const rows = {
      Paddle: ctrl.source === 'phone' ? `Your phone${rtcOpen() ? ', connected directly' : ''}` : ctrl.source === 'mouse' ? 'The mouse' : 'Waiting for your phone',
      Arm: `${Math.round(ctrl.armLen * 100)} cm, ${ctrl.armSource === 'measured' ? 'measured' : 'from your height'}`,
      Swing: kmh(ctrl.swingPeak),
      Sound: soundOn() ? 'On' : 'Off. Click or press a key on this screen',
      Picture: gfxNote.replace('×', ' × '),
    };
    if (net.state === 'hosting') rows.Online = `Waiting for a friend, code ${net.hostId}`;
    else if (vsPeer()) rows.Online = `Playing ${net.peerName}, ${ping}`;
    $('info').replaceChildren(...Object.entries(rows).flatMap(([a, b]) => [Object.assign(document.createElement('dt'), { textContent: a }), Object.assign(document.createElement('dd'), { textContent: b })]));
  }
  if (net.msg && performance.now() > net.msgUntil) setNetMsg('');
  if (!net.msg) $('netMsg').textContent = onlineHint();
}
setInterval(updateStatus, 200);

// ---------------------------------------------------------------- settings
// The panel at the side (the button in the corner, or Esc): what can be changed in a match, each with its
// key. The same switches are on the start screen (the level, the court), and most are on the phone too.
const OPTIONS = {
  level: { name: () => (train.on ? 'Ball machine' : 'Computer'), keys: ['1', '2', '3'], of: Object.entries(ASSIST).map(([n, a]) => [n, a.name]), now: () => Object.keys(ASSIST).find((n) => ASSIST[n] === assist), set: (v) => setLevel(v) },
  zone: { name: () => 'Hit zone', keys: ['H'], of: HIT_ZONES.map((z) => [z.id, z.name]), now: () => zone.id, set: (v) => setZone(HIT_ZONES.find((z) => z.id === v)) },
  guide: { name: () => 'Hit guide', keys: ['G'], of: [['on', 'On'], ['off', 'Off']], now: () => (guide.on ? 'on' : 'off'), set: (v) => setGuide(v === 'on') },
  camera: { name: () => 'Camera', keys: ['V'], of: [['pov', 'Your eyes'], ['chase', 'Behind you']], now: () => view.mode, set: setCamera },
  view: { name: () => 'View', keys: ['[', ']'], of: VIEW_WIDTHS.map((w) => [w.id, w.name]), now: () => viewWidth.id, set: (v) => setViewWidth(VIEW_WIDTHS.find((w) => w.id === v)) },
  venue: { name: () => 'Court', keys: ['L'], of: [['outdoor', 'Outdoor'], ['indoor', 'Indoor arena']], now: () => venue.id, set: (v) => setVenue(v) },
  gfx: { name: () => 'Graphics', keys: ['Q'], of: GFX_TIERS.map((t) => [t.id, t.name]), now: () => gfx.id, set: (v) => setGfx(GFX_TIERS.find((t) => t.id === v)) },
};
$('opts').innerHTML = Object.entries(OPTIONS)
  .map(
    ([id, o]) => `<div class="opt"><span id="opt-${id}">${o.name()}</span>
      <div class="seg" data-set="${id}" style="--n: ${o.of.length}" role="group" aria-labelledby="opt-${id}">${o.of.map(([v, name]) => `<button type="button" value="${v}">${name}</button>`).join('')}</div>
      <span class="keys" aria-hidden="true">${o.keys.map((k) => `<kbd>${k}</kbd>`).join('')}</span></div>`
  )
  .join('');
// every switch on the page shows what it's set to, whatever set it (a click, a key, the phone)
function syncOptions() {
  for (const el of document.querySelectorAll('.seg[data-set]')) {
    const now = OPTIONS[el.dataset.set].now();
    [...el.children].forEach((b, i) => {
      b.setAttribute('aria-pressed', b.value === now);
      if (b.value === now) el.style.setProperty('--i', i);
    });
  }
  $('opt-level').textContent = OPTIONS.level.name();
  $('opt-level').parentElement.classList.toggle('hidden', vsPeer());
}
document.addEventListener('click', (e) => {
  const b = e.target instanceof Element && e.target.closest('.seg[data-set] button');
  if (b) OPTIONS[b.parentElement.dataset.set].set(b.value);
});
// a setting changed: said at the bottom, unless the panel is open, where you see it
function echo(text, sub = '') {
  if (settingsOpen()) return;
  toast(text, sub ? 1800 : 1000, sub);
}
const settingsOpen = () => !$('settings').classList.contains('hidden');
// (a panel at the side is over the settings button)
const panelUp = () => document.body.classList.toggle('panel', settingsOpen() || (netUi.open && screenNow === 'play'));
function openSettings(on) {
  if (on === settingsOpen()) return;
  if (on) {
    netUi.open = false; // (one panel at a time)
    renderOnline();
    clearBanner();
    $('toast').classList.remove('show');
    syncOptions();
    const alone = !vsPeer();
    $('actNew').firstChild.textContent = train.on ? 'Start over ' : 'New match ';
    $('actTrain').firstChild.textContent = train.on ? 'Play a match ' : 'Warm up ';
    $('actTrain').classList.toggle('hidden', !alone);
    $('actSkip').classList.toggle('hidden', !train.on);
    $('actLeave').classList.toggle('hidden', !alone);
    $('actOnline').firstChild.textContent = net.state === 'off' ? 'Play online ' : 'Online match ';
  } else {
    // it waited while you were in here: the next ball isn't fired the moment you come out
    if (cpuServeAt < Infinity) cpuServeAt = Math.max(cpuServeAt, clock + 1.2);
    if (train.feedAt < Infinity) train.feedAt = Math.max(train.feedAt, clock + 1.2);
    afterBanner(); // (what it's waiting for, if it's paused)
  }
  // (closed, the keys are the game's again: no ring left round a button)
  const at = document.activeElement;
  if (!on && (at === $('setBtn') || $('settings').contains(at))) at.blur();
  $('settings').classList.toggle('hidden', !on);
  $('setBtn').setAttribute('aria-expanded', on);
  panelUp();
  updateStatus();
}
$('setBtn').addEventListener('click', () => openSettings(true));
$('setClose').addEventListener('click', () => openSettings(false));
for (const [id, act] of [
  ['actNew', () => newMatch()],
  ['actTrain', () => setTraining(!train.on)],
  ['actSkip', () => skipDrill()],
  ['actLeave', () => toLobby()],
  ['actOnline', () => toggleOnline(true)],
]) {
  $(id).addEventListener('click', () => {
    openSettings(false);
    act();
  });
}

// ---------------------------------------------------------------- how it ended
// A moment after the last point: the two of you at the net, the score, how it went, another match, and
// somebody buys the coffee. It stays until you play again: the phone may be busy with that code meanwhile.
const RESULT_AFTER = 1.5; // s
let resultAt = Infinity;
let result = null; // { who, name, won, you, them, facts }
function resultSoon(after = RESULT_AFTER) {
  const secs = (from) => mmss(Math.max(0, clock - from));
  if (train.on) {
    result = { who: 'train', won: true, you: train.target, facts: { 'In the court': `${train.inCount} of ${train.balls}`, 'Fastest swing': train.top ? kmh(train.top) : '', Time: secs(train.startAt) } };
  } else {
    const shots = stats.longest ? `${stats.longest} shot${stats.longest === 1 ? '' : 's'}` : '';
    result = { who: vsPeer() ? 'friend' : 'cpu', name: vsPeer() ? net.peerName : 'The computer', won: match.you > match.cpu, you: match.you, them: match.cpu, facts: { 'Longest rally': shots, 'Fastest swing': stats.top ? kmh(stats.top) : '', Time: secs(stats.startAt) } };
  }
  resultAt = clock + after;
}
function showResult() {
  resultAt = Infinity;
  if (!result || !match.over) return;
  clearBanner();
  netUi.open = false;
  ball.state = 'hidden';
  zoneBox.visible = landMark.visible = false;
  renderResult();
  show('result');
  $('result').scrollTop = 0;
  $('resTitle').focus({ preventScroll: true });
}
function renderResult() {
  const r = result;
  if (!r) return;
  const drills = r.who === 'train';
  const gone = r.who === 'friend' && !vsPeer(); // (they've left since)
  const title = drills ? 'You’re warmed up.' : r.won ? 'You win!' : `${r.name} wins.`;
  $('resTitle').textContent = title;
  // as big as fits on one line, or two, however long their name is: how many letters the longer of the two has
  const words = title.split(' ');
  const longer = words.slice(1).map((_, i) => Math.max(words.slice(0, i + 1).join(' ').length, words.slice(i + 1).join(' ').length));
  const lines = title.length > 10 ? 2 : 1;
  $('resTitle').style.setProperty('--l', lines);
  $('resTitle').style.setProperty('--w', lines > 1 ? Math.min(...longer) : title.length);
  $('resYou').previousElementSibling.textContent = drills ? 'On target' : 'You';
  $('resYou').textContent = r.you;
  $('resThem').parentElement.classList.toggle('hidden', drills);
  $('resName').textContent = r.name || '';
  $('resThem').textContent = r.them ?? '';
  $('resFacts').replaceChildren(
    ...Object.entries(r.facts)
      .filter(([, v]) => v)
      .map(([k, v]) => {
        const box = document.createElement('div');
        box.append(Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: v }));
        return box;
      })
  );
  $('again').textContent = drills ? 'Go again' : gone ? 'Play the computer' : vsPeer() && net.role === 'guest' ? 'Ask for a rematch' : 'Play again';
  $('change').textContent = drills ? 'Play a match' : vsPeer() ? 'Leave the match' : 'Change opponent';
  $('resHint').textContent = gone ? `${r.name} left the match.` : ctrl.source === 'phone' ? 'Or swing hard to go again.' : ctrl.source === 'mouse' ? 'Or press R to go again.' : 'Your phone disconnected. You’ll get a new code to scan.';
  $('resTreat').textContent = drills ? 'Coffee break?' : r.won ? 'Winner buys the coffee.' : 'Loser buys the coffee.';
}
$('again').addEventListener('click', () => {
  if (ctrl.source === 'none') toLobby(train.on ? 'train' : vsPeer() ? 'friend' : 'cpu'); // (the phone has gone since: the code again)
  else newMatch();
});
$('change').addEventListener('click', () => {
  if (vsPeer()) leaveOnline();
  if (!train.on) toLobby();
  else if (ctrl.source === 'none') toLobby('cpu');
  else setTraining(false); // (warmed up: now the match)
});
// Buy Me a Coffee's panel, opened from the button in the corner (their script: see the end of index.html)
const coffeeOpen = () => $('bmc-iframe')?.parentElement?.style.width === '100%';
const closeCoffee = () => coffeeOpen() && $('bmc-iframe').parentElement.click();

// ---------------------------------------------------------------- sound
// The court's sounds are made once, at the start (see sounds.js). Each plays where it happens: left
// or right of you as you look, quieter and duller the further off (their baseline is 13 m from you),
// with a little of the court's echo, more of it from far away. The game's own signals (a step taken,
// a ball on its way, a result) are soft chimes, not on the court.
let actx = null;
const audio = { out: null, echo: null, bank: null, hinted: false };
function unlockAudio() {
  try {
    if (!actx) {
      actx = new (window.AudioContext || window.webkitAudioContext)();
      setupAudio();
    }
    if (actx.state !== 'running') actx.resume().catch(() => {});
  } catch {}
}
const soundOn = () => !!audio.bank && actx.state === 'running';
function setupAudio() {
  const out = actx.createGain();
  out.gain.value = 0.85;
  // a cap on the loudest moments, so a pile of sounds at once never distorts
  const cap = actx.createDynamicsCompressor();
  cap.threshold.value = -6;
  cap.knee.value = 6;
  cap.ratio.value = 4;
  cap.attack.value = 0.001;
  cap.release.value = 0.1;
  out.connect(cap).connect(actx.destination);
  audio.out = out;
  const echo = actx.createConvolver();
  echo.normalize = false; // (its level is set in courtEcho)
  echo.buffer = toBuffer(courtEcho(actx.sampleRate));
  echo.connect(out);
  audio.echo = echo;
  const made = makeSounds(actx.sampleRate);
  for (const k of Object.keys(made)) made[k] = made[k].map((takes) => takes.map((x) => toBuffer([x])));
  audio.bank = made;
}
function toBuffer(chans) {
  const b = actx.createBuffer(chans.length, chans[0].length, actx.sampleRate);
  chans.forEach((x, i) => b.getChannelData(i).set(x));
  return b;
}
// (tried at once: a page opened by a click on this site may play straight away; otherwise the first
// click or key here starts it, and until then the settings panel says so)
unlockAudio();
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);

// A sound on the court, at (x, y, z): `level` 0 .. 1 picks how hard (for those that have levels),
// `vol` how loud it is up close.
const _sndEar = new THREE.Vector3();
const _sndRel = new THREE.Vector3();
const _sndRight = new THREE.Vector3();
function playAt(name, level, x, y, z, vol = 1) {
  if (!soundOn()) return;
  const set = audio.bank[name];
  const takes = set[Math.round(clamp(level, 0, 1) * (set.length - 1))];
  const src = actx.createBufferSource();
  src.buffer = takes[Math.floor(Math.random() * takes.length)];
  src.playbackRate.value = 1 + (Math.random() - 0.5) * 0.05; // (no two quite alike)
  // from your ears, with left and right as you see it
  _sndEar.set(player.pos.x, 1.6 * rigP.s - player.drop, player.pos.z);
  _sndRel.set(x, y, z).sub(_sndEar);
  const d = _sndRel.length();
  _sndRight.setFromMatrixColumn(camera.matrixWorld, 0);
  const dull = actx.createBiquadFilter(); // the air takes the edge off a far sound
  dull.type = 'lowpass';
  dull.frequency.value = 18000 / (1 + d / 7);
  dull.Q.value = -3; // (dB: no bump at the cut)
  const g = actx.createGain();
  g.gain.value = vol / (1 + Math.max(0, d - 1) / 4); // their baseline: a quarter as loud as your paddle
  let node = src.connect(dull).connect(g);
  if (actx.createStereoPanner) {
    const pan = actx.createStereoPanner();
    pan.pan.value = clamp((_sndRel.dot(_sndRight) / Math.max(d, 0.5)) * 0.8, -0.8, 0.8);
    node = node.connect(pan);
  }
  node.connect(audio.out);
  if (!gfx.cheap) {
    // (a TV skips the echo)
    const send = actx.createGain();
    send.gain.value = Math.min(1, 0.4 + 0.045 * d);
    node.connect(send).connect(audio.echo);
  }
  src.start();
}

// paddle on ball, as loud and sharp as the shot that comes off it: a dink (5 m/s) .. a drive (17 m/s+).
// A serve is an underhand stroke, never hit flat out: its pop stays round and moderate, however fast
// the ball leaves (a hard serve got the drive's loudest, sharpest crack, and sounded like a smash).
const SERVE_SOUND = 0.4; // the most a serve's pop gets, of the scale above
function hitSound(serve = false) {
  let lv = clamp((Math.hypot(ball.vx, ball.vy, ball.vz) - 5) / 12, 0, 1);
  if (serve) lv = SERVE_SOUND * Math.sqrt(lv);
  playAt('hit', lv, ball.x, ball.y, ball.z, 0.45 + 0.55 * lv);
}
// the ball on the court, or into the fence, as hard as it came in (see stepBall)
function courtSounds(ev) {
  if (ev.bounce && ev.impact > 0.8) playAt('bounce', (ev.impact - 0.8) / 7, ball.x, 0, ball.z, 0.3 + 0.35 * clamp(ev.impact / 8, 0, 1));
  if (ev.fence && ev.impact > 1) playAt('fence', 1, ball.x, ball.y, ball.z, 0.25 + 0.4 * clamp(ev.impact / 15, 0, 1));
}
const netSound = () => playAt('net', 1, ball.x, Math.max(ball.y, 0.4), ball.z, 0.7);

// a soft bell for the game's own signals: the note, with a little of the octave above. `delay` s.
function chime(freq, dur = 0.12, vol = 0.14, delay = 0) {
  if (!soundOn()) return;
  const t = actx.currentTime + delay;
  const g = actx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.08);
  g.connect(audio.out);
  for (const [mul, a] of [
    [1, 1],
    [2, 0.2],
  ]) {
    const o = actx.createOscillator();
    o.frequency.value = freq * mul;
    const og = actx.createGain();
    og.gain.value = a;
    o.connect(og).connect(g);
    o.start(t);
    o.stop(t + dur + 0.1);
  }
}
function sfxWin(won) {
  (won ? [523, 659, 784, 1046] : [392, 330, 262]).forEach((f, i) => chime(f, 0.28, 0.17, i * 0.14));
}

// ---------------------------------------------------------------- networking
// How to scan it: from your own computer's server (plain http) the phone needs the same Wi-Fi and accepts
// that computer's certificate; on the website (https) it needs neither.
document.querySelectorAll(location.protocol === 'https:' ? '#lobby .lanOnly' : '#lobby .webOnly').forEach((el) => el.remove());
// the way round a camera that won't read it: the address, and the code as letters under it
function phoneAddress(url) {
  const bold = Object.assign(document.createElement('b'), { id: 'phoneUrl' });
  // (your own computer's needs its https:// typed, the website's doesn't)
  bold.textContent = String(url || '').replace(/\?.*$/, '').replace(location.protocol === 'https:' ? /^https:\/\// : /^$/, '');
  $('typed').replaceChildren(...(url ? ['Or open ', bold, ' on your phone and type the code.'] : ['Lost the connection to the game’s server. Trying again…']));
  $('lobby').dataset.link = url ? 'up' : 'down';
}
let ws = null;
function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  // the origin lets the server hand out phone and share links for the address this page was opened on
  ws.onopen = () => send({ t: 'host', origin: location.origin });
  ws.onclose = () => {
    phoneAddress(null);
    phoneGone(); // (back, this page gets a new code: the phone scans that)
    if (net.state !== 'off') endOnline('Lost the connection to the server');
    setTimeout(connect, 1500);
  };
  ws.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    onMessage(m);
  };
}
// a keepalive, so a quiet connection (the monitor waiting at the QR code, say) isn't dropped
setInterval(() => send({ t: 'ka' }), 30000);

// ---- the direct link to the phone (WebRTC). The server may be far away (on the website), so once the
// phone and this computer find a way to reach each other (the same Wi-Fi, usually), the paddle's stream
// goes straight between them. The server only carries the setup ('rtc' messages); until the link opens,
// or if it can't be made, everything goes through the server as before.
const RTC_CONFIG = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }] };
const PHONE_LINK_SAYS = new Set(['o', 'setup', 'center', 'sweep', 'arm', 'ready', 'restart', 'step', 'guide', 'zone', 'view', 'gfx', 'venue', 'mode', 'ping']);
const rtc = { pc: null, ch: null, early: [] };
const rtcOpen = () => rtc.ch?.readyState === 'open';
function rtcStop() {
  const pc = rtc.pc;
  Object.assign(rtc, { pc: null, ch: null, early: [] });
  if (pc) {
    try {
      pc.close();
    } catch {}
  }
}
function rtcStart() {
  rtcStop();
  if (typeof RTCPeerConnection !== 'function') return;
  const pc = new RTCPeerConnection(RTC_CONFIG);
  // unordered and never resent: a late paddle reading is no use, the next one is already on its way
  const ch = pc.createDataChannel('paddle', { ordered: false, maxRetransmits: 0 });
  Object.assign(rtc, { pc, ch });
  ch.onmessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    if (m && PHONE_LINK_SAYS.has(m.t)) onMessage(m);
  };
  pc.onicecandidate = (e) => {
    if (e.candidate && rtc.pc === pc) send({ t: 'rtc', ice: e.candidate.toJSON() });
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'failed' && rtc.pc === pc) rtcStop();
  };
  pc.createOffer()
    .then((offer) => pc.setLocalDescription(offer))
    .then(() => {
      if (rtc.pc === pc) send({ t: 'rtc', sdp: pc.localDescription.toJSON() });
    })
    .catch(() => {});
}
function onRtc(m) {
  const pc = rtc.pc;
  if (!pc) return;
  if (m.sdp?.type === 'answer') {
    pc.setRemoteDescription(m.sdp)
      .then(() => {
        for (const c of rtc.early.splice(0)) pc.addIceCandidate(c).catch(() => {});
      })
      .catch(() => {});
  } else if (m.ice) {
    if (pc.remoteDescription) pc.addIceCandidate(m.ice).catch(() => {});
    else if (rtc.early.length < 50) rtc.early.push(m.ice);
  }
}
// to the phone: the buzz on a hit and the latency replies take the direct link when it's open
function toPhone(msg) {
  if (rtcOpen()) {
    try {
      rtc.ch.send(JSON.stringify(msg));
      return;
    } catch {}
  }
  send(msg);
}

function onMessage(m) {
  switch (m.t) {
    case 'room':
      $('roomCode').textContent = m.code;
      phoneAddress(m.phoneUrl);
      $('qr').innerHTML = m.qrSvg;
      net.shareUrl = typeof m.shareUrl === 'string' ? m.shareUrl : '';
      renderOnline();
      // opened from a friend's link (…/play?join=CODE): join their match
      if (net.joinAsked.length === 5 && net.state === 'off') {
        const code = net.joinAsked;
        net.joinAsked = '';
        history.replaceState(null, '', location.pathname);
        $('netCode').value = code;
        joinMatch(code);
      }
      break;
    // online matches
    case 'mp-list':
      net.list = (Array.isArray(m.list) ? m.list : [])
        .filter((x) => x && typeof x.id === 'string' && /^[A-Z0-9]{5}$/.test(x.id))
        .slice(0, 50)
        .map((x) => ({ id: x.id, name: cleanName(x.name) || 'Player' }));
      renderOnline();
      break;
    case 'mp-hosting':
      net.state = 'hosting';
      net.hostId = String(m.id || '').slice(0, 8);
      net.msg = '';
      renderOnline();
      break;
    case 'mp-paired':
      if (m.via) openPeerLink(m.via); // first, so the hello below waits for it
      onPaired(m.role, m.name);
      break;
    case 'mp-left':
      if (vsPeer()) endOnline(`${net.peerName} left the match`);
      break;
    case 'mp-error':
      net.joining = 0;
      setNetMsg(String(m.message || 'Something went wrong.').slice(0, 120));
      break;
    case 'peer':
      onPeer(m.d);
      break;
    case 'phone-connected':
      rtcStart();
      ctrl.source = 'phone';
      ctrl.hasOrientation = false;
      ctrl.gyroSeen = false;
      ctrl.lastTs = -Infinity; // a new page: its own clock starts again
      resetPhoneTrack();
      ctrl.phonePlaying = false; // (it says so if it is: see 'setup')
      ctrl.lastO = performance.now();
      hide('lobby');
      lobbyNote('');
      clearBanner();
      send({ t: 'guide-state', on: guide.on });
      send({ t: 'zone-state', zone: zone.id });
      send({ t: 'view-state', view: viewWidth.id });
      send({ t: 'gfx-state', gfx: gfx.id });
      send({ t: 'venue-state', venue: venue.id });
      send({ t: 'mode-state', train: train.on });
      send({ t: 'stance', n: player.stance });
      if (phase !== 'play') {
        phase = 'setup';
        ball.state = 'hidden';
        show('setup');
        setSetup('Phone connected.', 'Follow the steps on your phone.', null);
      } else {
        // In a match, it waits for this phone to be on its play screen: one that reconnected by itself
        // says so straight away, and the match goes on with its first paddle reading. A new page goes
        // through the setup first, then Play.
        pauseMine('gone');
        if (pause.mine) {
          setTimeout(() => {
            if (!pause.mine || ctrl.source !== 'phone') return;
            show('setup');
            if (ctrl.phonePlaying) setSetup('Paused.', 'Wake your phone up to carry on.', null);
            else setSetup('Paused.', 'Follow the steps on your phone, then tap <b>Play</b>.', null);
          }, 1200);
        } else {
          banner('Phone reconnected', 'Paddle off? Tap the gear on your phone, then Recenter', 2000);
          renderResult();
        }
      }
      break;
    case 'phone-disconnected':
      phoneGone();
      break;
    case 'o': // orientation stream
      if (!phoneReading(m)) break; // (older than one already here)
      ctrl.lastO = performance.now();
      // awake again, or back on its play screen after reconnecting: a paused match goes on
      if (pause.mine === 'quiet' || (pause.mine && ctrl.phonePlaying)) resumeMine();
      ctrl.gyroSpeed = (m.w || 0) * D2R;
      if (m.w > 120) ctrl.gyroSeen = true; // deg/s: any brisk move shows the rotation rate is real
      if (!ctrl.hasOrientation) {
        ctrl.hasOrientation = true;
        ctrl.qSmooth.copy(ctrl.yawFix).multiply(ctrl.qRaw);
      }
      break;
    case 'setup':
      ctrl.hand = m.hand === 'L' ? -1 : 1;
      // the same height again (a phone reconnecting) keeps the arm length the sweep measured
      if (m.heightCm && Math.round(m.heightCm) !== Math.round(ctrl.heightM * 100)) setPlayerHeight(m.heightCm);
      else rebuildPlayerRig();
      // A phone that reconnected by itself says whether it's still on its play screen: then a paused
      // match goes on with its next paddle reading (see 'o'). Otherwise this is the first setup step.
      ctrl.phonePlaying = m.playing === true;
      // (one that was set up before, and dropped out on the start screen: on from there)
      if (phase === 'setup' && ctrl.phonePlaying) paddleReady();
      else if (phase === 'setup' || (pause.mine && !ctrl.phonePlaying)) setSetup('Point at the screen.', 'Arm straight, phone like a paddle. Tap <b>Center</b>.', null);
      break;
    case 'center':
      calibrateCenter();
      armStraight(); // (as the phone asks)
      if (phase === 'setup' || pause.mine) {
        reachSphere.visible = true;
        setSetup('Centered.', 'Next: tap <b>Start</b> and swing big circles.', null);
      } else banner('Recentered', '', 700);
      break;
    case 'sweep':
      if (m.on) {
        reachSphere.visible = true;
        startSweep();
        setSetup(SWEEP_TITLE, SWEEP_TEXT, 0);
      } else finishSweep();
      break;
    case 'arm':
      if (Number.isFinite(m.r) && Number.isFinite(m.n)) ctrl.armMeasure = { r: m.r, n: m.n };
      break;
    case 'ready':
      reachSphere.visible = false;
      sweepGeo.setDrawRange(0, 0);
      handAtPlay();
      ctrl.phonePlaying = true;
      // back after a new setup: the paused match goes on
      if (pause.mine && !match.over) resumeMine();
      else {
        resumeMine(); // (the match it waited for is over: a new one)
        // online, Play after a recalibration mid-match keeps the match going
        if (phase === 'setup') paddleReady();
        else if (vsPeer() ? !net.sentReady || match.over : phase !== 'play' || match.over) newMatch();
      }
      break;
    case 'restart':
      newMatch();
      break;
    case 'guide': // toggle from the phone
      setGuide(m.on == null ? !guide.on : !!m.on);
      break;
    case 'zone': // hit zone size picked on the phone
      setZone(HIT_ZONES.find((z) => z.id === m.zone));
      break;
    case 'gfx': // graphics quality picked on the phone (a TV wants Low)
      setGfx(GFX_TIERS.find((t) => t.id === m.gfx));
      break;
    case 'venue': // outdoor or indoor, picked on the phone
      setVenue(String(m.venue));
      break;
    case 'view': // view width picked on the phone
      setViewWidth(VIEW_WIDTHS.find((w) => w.id === m.view));
      break;
    case 'mode': // Training switched on or off on the phone
      setTraining(!!m.train);
      break;
    case 'step': // a step: swiped (d: +1 toward the screen, -1 back), tapped (to), or felt (d, and sg)
      if (Number.isInteger(m.to)) stepCourt(0, m.to);
      // felt by the phone: it may have been your arm (see judgeStep), which says when it knows
      else if (Number.isFinite(m.sg) && ctrl.reachLive && ctrl.handK != null) feltStep(m.sg, Math.sign(num(m.d)), 1);
      else stepCourt(num(m.d));
      break;
    case 'ping':
      toPhone({ t: 'pong', id: m.id });
      if (Number.isFinite(m.l)) ctrl.oneWay = clamp(m.l, 0, 250) / 1000; // half its last round trip
      break;
    case 'rtc': // setting up the direct link, from the phone
      onRtc(m);
      break;
  }
}

// ---------------------------------------------------------------- online match
// Getting going: each desktop says 'ready' once its paddle is (Play tapped on the phone, or M for the
// mouse), and the host starts the match when both are. Rematches: the host starts one, the guest asks
// with 'again'. In a rally: 'st' carries your pose (~30 a second), 'hit' the ball as it leaves your
// paddle, 'pt' the call on a ball that came to you, with the new score.
const REASONS = ['Into the net', 'Fault', 'Out!', 'Serve in the kitchen', 'Serve in the wrong box', 'Missed it', 'Winner!'];
const r3 = (v) => Math.round(v * 1000) / 1000;
const netUi = { open: false }; // the online panel during play (O); while the lobby shows it is always there
// their avatar as drawn (eased toward the latest pose they sent)
const remPose = { dir: new THREE.Vector3(0.35, -0.8, -0.45).normalize(), q: new THREE.Quaternion(), ext: 0.5, lift: null, crouch: 0, k: null, off: new THREE.Vector3() };
const _fixFrom = new THREE.Vector3();
const _remDir = new THREE.Vector3();
const _remQ = new THREE.Quaternion();

// R, New match on the phone, a hard swing after match point, or Play on the phone
function newMatch() {
  if (!vsPeer()) {
    if (net.state === 'off') lobby.step = lobby.who = train.on ? 'train' : 'cpu';
    if (train.on) startTraining();
    else startMatch();
    return;
  }
  if (!net.sentReady || phase !== 'play') {
    waitForPeer();
    return;
  }
  if (net.role === 'host') {
    if (net.peerReady) startOnline();
  } else if (performance.now() - net.againAt > 2000) {
    net.againAt = performance.now();
    peerSend({ k: 'again' });
    banner('New match?', `Asking ${net.peerName}`, 1500);
    if (screenNow === 'result') $('resHint').textContent = `Asking ${net.peerName}…`;
  }
}

// our paddle is ready: wait at 0-0 until theirs is too
function waitForPeer() {
  onCourt();
  Object.assign(match, { you: 0, cpu: 0, server: net.role === 'guest' ? 'A' : 'P', over: false });
  Object.assign(rally, { lastHitter: null, bounces: 0, hits: 0, smash: false });
  ball.state = 'hidden';
  nextServeAt = cpuServeAt = Infinity;
  player.plan = cpu.plan = null;
  marker.visible = false;
  net.live = false;
  net.pendingCall = null;
  net.sentReady = true;
  updateScore();
  peerSend({ k: 'ready' });
  if (net.role === 'host' && net.peerReady) startOnline();
  else {
    banner(`Waiting for ${net.peerName}`, 'It starts when both paddles are ready', 0);
    sendScore(`Waiting for ${net.peerName}`);
  }
  renderOnline();
}

// host: both paddles are ready
function startOnline() {
  net.matchNo++;
  net.live = true;
  peerSend({ k: 'start', g: net.matchNo });
  startMatch();
}

function onPaired(role, name) {
  Object.assign(net, {
    state: 'paired',
    role: role === 'guest' ? 'guest' : 'host',
    hostId: null,
    peerName: cleanName(name) || 'Player',
    sentReady: false,
    peerReady: false,
    live: false,
    matchNo: 0,
    remote: null,
    pendingCall: null,
    lastHeard: performance.now(),
    msg: '',
    joining: 0,
  });
  pause.theirs = false;
  if (train.on) {
    // a friend, found in the middle of a warm-up: the machine goes, the match is on
    train.on = false;
    applyTrainScene();
    send({ t: 'mode-state', train: false });
  }
  // their avatar starts from where the CPU's was
  remPose.dir.set(-cpu.armDir.x, cpu.armDir.y, -cpu.armDir.z);
  remPose.q.copy(cpu.avatar.paddle.quaternion);
  Object.assign(remPose, { ext: 0.5, lift: null, crouch: 0, k: null });
  remPose.off.set(0, 0, 0);
  peerSend(helloMsg());
  peerSend({ k: 'ping', t: performance.now() });
  chime(660, 0.16, 0.16);
  netUi.open = false;
  // (on the start screen it says so there, with the code to scan next, unless there's a paddle in hand)
  if (phase === 'play' || (phase === 'lobby' && ctrl.source !== 'none')) waitForPeer();
  updateScore();
  renderOnline();
}

// The match is over: they left, we left, or the server connection dropped. Back to the CPU.
function endOnline(text = '') {
  const wasPaired = vsPeer();
  closePeerLink();
  Object.assign(net, { state: 'off', role: null, hostId: null, sentReady: false, peerReady: false, live: false, remote: null, pendingCall: null, joining: 0 });
  pause.theirs = false;
  setNetMsg(text);
  if (wasPaired) {
    rigA = makeRig(1.75, 1, 0.7, CPU_PADDLE_SCALE);
    tableA = buildReachTable(rigA);
    cpu.avatar.scale = 1;
    cpu.avatar.group.scale.setScalar(1);
    ballFix.set(0, 0, 0);
    if (phase === 'play' && match.over) renderResult(); // (how it ended stays up)
    else if (phase === 'play') {
      lobby.step = lobby.who = 'cpu';
      startMatch();
      banner(text, 'You’re playing the computer now', 2600);
    }
  }
  updateScore();
  renderOnline();
}

function leaveOnline() {
  send({ t: 'mp-leave' });
  netUi.open = false;
  endOnline(vsPeer() ? 'You left the match' : '');
}

function onPeer(d) {
  if (!vsPeer() || !d || typeof d !== 'object') return;
  net.lastHeard = performance.now();
  switch (d.k) {
    case 'hello':
      peerHello(d);
      break;
    case 'st':
      peerState(d);
      break;
    case 'ready':
      net.peerReady = true;
      if (net.role === 'host' && net.sentReady && !net.live && phase === 'play') startOnline();
      renderOnline();
      break;
    case 'start': // to the guest: the host started a match
      if (net.role !== 'guest') break;
      net.matchNo = Math.max(0, Math.round(num(d.g)));
      net.live = true;
      net.peerReady = true;
      startMatch();
      break;
    case 'again': // to the host: the guest wants a new match
      net.peerReady = true;
      if (net.role === 'host' && net.sentReady && phase === 'play') startOnline();
      break;
    case 'hit':
      peerHit(d);
      break;
    case 'pt':
      peerPoint(d);
      break;
    case 'pause': // their phone dropped out: wait for it (see pauseMine)
      if (phase !== 'play' || match.over || pause.theirs) break;
      pause.theirs = true;
      haltPlay();
      afterBanner();
      sendScore(`Paused: waiting for ${net.peerName}’s phone`);
      break;
    case 'resume':
      if (!pause.theirs) break;
      pause.theirs = false;
      goOn();
      break;
    case 'ping':
      peerSend({ k: 'pong', t: num(d.t) });
      break;
    case 'pong': {
      const rtt = (performance.now() - num(d.t)) / 1000;
      if (rtt >= 0 && rtt < 5) net.rtt = net.rtt * 0.7 + rtt * 0.3;
      break;
    }
  }
}

// their name, height and hand, for drawing them
function peerHello(d) {
  net.peerName = cleanName(d.name) || net.peerName || 'Player';
  const h = clamp(num(d.h) || 1.75, 1.1, 2.2);
  const arm = clamp(num(d.arm) || heightArm(h), 0.4, 1.1);
  rigA = makeRig(h, d.hand === -1 ? -1 : 1, arm, CPU_PADDLE_SCALE);
  tableA = buildReachTable(rigA);
  cpu.avatar.scale = h / 1.75;
  cpu.avatar.group.scale.setScalar(cpu.avatar.scale);
  updateScore();
  renderOnline();
}

// their pose, turned half round into our frame
function peerState(d) {
  if (!Array.isArray(d.p) || !Array.isArray(d.d) || !Array.isArray(d.q)) return;
  const r = net.remote || (net.remote = { pos: new THREE.Vector3(), dir: remPose.dir.clone(), q: remPose.q.clone(), ext: 0.5, lift: null, crouch: 0, k: null, off: new THREE.Vector3() });
  r.pos.set(clamp(-num(d.p[0]), -12, 12), 0, clamp(-num(d.p[1]), -16, 16));
  // the paddle direction is in their body's frame (their body faces -Z in their world): use it as is
  _remDir.set(num(d.d[0]), num(d.d[1]), num(d.d[2]));
  if (_remDir.lengthSq() > 0.25) r.dir.copy(_remDir.normalize());
  _remQ.set(num(d.q[0]), num(d.q[1]), num(d.q[2]), num(d.q[3]));
  if (_remQ.lengthSq() > 0.25) r.q.copy(_remQ.normalize()).premultiply(Q_HALF_TURN);
  r.ext = clamp(num(d.e), 0, 1);
  r.lift = d.l == null ? null : clamp(num(d.l), 0, 1);
  r.crouch = clamp(num(d.c), 0, 1);
  r.k = d.rk == null ? null : clamp(num(d.rk), 0, 1); // (an older page doesn't send it: their arm is guessed)
  if (r.k != null && Array.isArray(d.o) && d.o.length === 3) r.off.set(clamp(num(d.o[0]), -0.6, 0.6), clamp(num(d.o[1]), -0.6, 0.6), clamp(num(d.o[2]), -0.6, 0.6));
  else r.off.set(0, 0, 0);
}

function drawRemote(dt, placed = false) {
  const r = net.remote;
  if (r) {
    const k = 1 - Math.exp(-dt * 18);
    if (!placed) cpu.pos.lerp(r.pos, k); // (placed: at the net, see drawStage)
    remPose.dir.lerp(r.dir, k).normalize();
    remPose.q.slerp(r.q, k);
    remPose.ext += (r.ext - remPose.ext) * k;
    remPose.lift = r.lift == null ? null : remPose.lift == null ? r.lift : remPose.lift + (r.lift - remPose.lift) * k;
    remPose.crouch += (r.crouch - remPose.crouch) * k;
    remPose.k = r.k == null ? null : remPose.k == null ? r.k : remPose.k + (r.k - remPose.k) * k;
    remPose.off.lerp(r.off, k);
  }
  drawBody(cpu, rigA, true, remPose.dir, remPose.ext, remPose.q, null, remPose.lift, remPose.crouch, remPose.k, remPose.k == null ? null : remPose.off);
}

// They hit the ball: take it from them, caught up for the time the message took to get here.
function peerHit(d) {
  if (!net.live || match.over || d.g !== net.matchNo || d.n !== rallyId()) return;
  if (!Array.isArray(d.b) || d.b.length !== 6 || ball.state === 'hidden') return;
  const b = d.b.map(num);
  _fixFrom.copy(ballMesh.position); // where the ball is drawn now
  Object.assign(ball, {
    x: clamp(-b[0], -12, 12),
    y: clamp(b[1], BALL_R, 20),
    z: clamp(-b[2], -20, 20),
    vx: clamp(-b[3], -40, 40),
    vy: clamp(b[4], -40, 40),
    vz: clamp(-b[5], -40, 40),
    state: 'live',
  });
  rally.lastHitter = 'A';
  rally.bounces = 0;
  rally.hits++;
  rally.smash = d.s === 1;
  net.pendingCall = null;
  player.plan = null;
  if (rally.smash) smashFx('SMASH!', net.peerName, true);
  else {
    trail.material.color.setHex(TRAIL_COLOR);
    hitSound(rally.hits === 1); // (the rally's first hit is their serve)
  }
  const steps = Math.round(clamp(net.rtt / 2, 0, 0.15) / DT);
  for (let i = 0; i < steps && ball.state === 'live'; i++) {
    stepBall(ball, DT, _stepEv);
    rules(_stepEv);
  }
  ballFix.copy(_fixFrom).sub(_tmpB.set(ball.x, ball.y, ball.z));
  if (ballFix.length() > 3) ballFix.set(0, 0, 0);
  if (ball.state === 'live') planPlayer();
}

// their call on a ball that went to them, with the score (theirs first)
function peerPoint(d) {
  if (!net.live || d.g !== net.matchNo || !Array.isArray(d.sc)) return;
  const theirs = clamp(Math.round(num(d.sc[0])), 0, 99);
  const ours = clamp(Math.round(num(d.sc[1])), 0, 99);
  if (ours + theirs <= match.you + match.cpu) return; // already counted
  let reason = REASONS.includes(d.r) ? d.r : 'Point';
  if (reason === 'Missed it') reason = 'Winner!'; // said from their side of the net
  else if (reason === 'Winner!') reason = 'Missed it';
  awardPoint(d.w === 'P' ? 'A' : 'P', reason, [ours, theirs]);
}

// every frame while paired: our pose ~30 times a second, and our own call on our own shot if theirs
// never came
function netTick(nowMs) {
  if (nowMs - net.lastSent >= 33) {
    net.lastSent = nowMs;
    const q = ctrl.qPaddle;
    peerSend({
      k: 'st',
      p: [r3(player.pos.x), r3(player.pos.z)],
      d: [r3(ctrl.dir.x), r3(ctrl.dir.y), r3(ctrl.dir.z)],
      e: r3(ctrl.extend),
      l: ctrl.source === 'none' ? null : r3(ctrl.lift),
      q: [r3(q.x), r3(q.y), r3(q.z), r3(q.w)],
      c: r3(ctrl.crouch),
      // how far out the arm is, when it's known (see armPose), and where the hand is off the model's place
      // (see trackHand). (Not `k`: that's what kind of message this is.)
      rk: ctrl.handK == null ? null : r3(ctrl.handK),
      o: ctrl.handK == null ? null : [r3(ctrl.handOff.x), r3(ctrl.handOff.y), r3(ctrl.handOff.z)],
    });
  }
  const pc = net.pendingCall;
  if (pc && clock - pc.at > 1.5) {
    net.pendingCall = null;
    if (net.live && pc.n === rallyId() && ball.state === 'live') {
      awardPoint(pc.winner, pc.reason);
      peerSend({ k: 'pt', w: pc.winner, r: pc.reason, sc: [match.you, match.cpu], g: net.matchNo });
    }
  }
}
setInterval(() => {
  if (vsPeer()) peerSend({ k: 'ping', t: performance.now() });
}, 2000);

// ---- the online panel
function setNetMsg(text) {
  net.msg = text || '';
  net.msgUntil = performance.now() + 10000;
  renderOnline();
}
function onlineHint() {
  if (net.joining && performance.now() - net.joining < 8000) return 'Joining…';
  if (!vsPeer() || screenNow === 'menu') return '';
  if (net.live) return match.over ? 'For a rematch, press R.' : 'First to 11, win by two.';
  return `Waiting for ${net.peerName}…`;
}
function toggleOnline(on = !netUi.open) {
  netUi.open = on;
  if (on) openSettings(false);
  renderOnline();
}
function renderOnline() {
  const el = $('online');
  const atLobby = !$('lobby').classList.contains('hidden');
  // in the start screen's "A friend" step while that shows, at the side (O) during a match
  const home = atLobby ? $('friendSlot') : document.body;
  if (el.parentElement !== home) home.appendChild(el);
  el.className = atLobby ? 'docked' : `side-panel hud${netUi.open ? '' : ' hidden'}`;
  panelUp();
  $('netIdle').classList.toggle('hidden', net.state !== 'off');
  $('netHosting').classList.toggle('hidden', net.state !== 'hosting');
  $('netPaired').classList.toggle('hidden', net.state !== 'paired');
  $('netHostId').textContent = net.hostId || '';
  $('netPeer').textContent = net.peerName;
  // while hosting: a link that opens the game and joins this match straight away
  $('netShare').textContent = (net.hostId && joinLink(net.hostId)) || '…';
  $('netMsg').textContent = net.msg || onlineHint();
  $('netMsg').classList.toggle('err', !!net.msg);
  const list = net.list.filter((x) => x.id !== net.hostId);
  $('netListWrap').classList.toggle('hidden', !list.length);
  $('netList').innerHTML = list.map((x) => `<li><span>${esc(x.name)}</span><button type="button" class="btn btn-white" data-join="${x.id}" aria-label="Join ${esc(x.name)}">Join</button></li>`).join('');
  renderLobby();
}
function joinLink(id) {
  try {
    const u = new URL(net.shareUrl);
    u.searchParams.set('join', id);
    return u.href;
  } catch {
    return net.shareUrl;
  }
}
function joinMatch(id) {
  const code = String(id || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
  if (code.length !== 5) {
    setNetMsg('A match code is 5 letters and numbers.');
    return;
  }
  net.msg = '';
  net.joining = performance.now();
  send({ t: 'mp-join', id: code, name: net.name });
  renderOnline();
}

// ---- the start screen
// One thing at a time: who to play (the computer, a friend online, the ball machine), then the code to scan
// with the phone. With a paddle in hand already (you're back here after a match) picking one starts it. A
// friend found, or being waited for, means the friend step whatever was picked. /play?vs=cpu|friend|train
// (the home page's buttons) and /play?join=CODE (a friend's link) skip the first step.
const lobby = { step: 'pick', who: 'cpu' }; // step: pick | cpu | friend | train; who: the one pointed at
function lobbyStep(step) {
  lobby.step = step;
  if (step !== 'pick') lobby.who = step;
  lobbyNote('');
  renderLobby();
  // (by keyboard, or read aloud: on to what the step says, not back to the top of the page)
  if (byKey()) $({ pick: 'stepPick', friend: 'stepFriend' }[step] || 'stepScan').querySelector('h1').focus({ preventScroll: true });
}
const byKey = () => document.documentElement.classList.contains('by-key');
// back here from a match, or from how it ended
function toLobby(step = 'pick') {
  phase = 'lobby';
  resultAt = nextServeAt = cpuServeAt = Infinity;
  match.over = false;
  pause.mine = null;
  player.plan = cpu.plan = null;
  train.cur = train.next = null;
  train.feedAt = train.drillAt = Infinity;
  ball.state = 'hidden';
  clearBanner();
  setTraining(step === 'train');
  lobbyStep(step);
  show('lobby');
  hide('result');
  hide('setup');
  $('lobby').scrollTop = 0;
}
// The paddle is in hand (your phone is set up, or it's the mouse). On to the court, unless you're still
// choosing, or it's a friend you're waiting for: their link stays up until they come
function paddleReady() {
  if (vsPeer() || lobby.step === 'cpu' || lobby.step === 'train') return newMatch();
  phase = 'lobby';
  show('lobby');
  hide('setup');
  renderLobby();
}
function lobbyNote(text) {
  $('lobbyNote').textContent = text;
  $('lobbyNote').classList.toggle('hidden', !text);
}
function renderLobby() {
  const el = $('lobby');
  if (net.state !== 'off') lobby.step = 'friend';
  el.dataset.step = lobby.step;
  el.dataset.net = net.state;
  el.dataset.hand = ctrl.source;
  for (const b of el.querySelectorAll('.foe')) b.classList.toggle('on', b.dataset.who === lobby.who);
  $('friendTitle').textContent = net.state === 'hosting' ? 'Send them this link.' : vsPeer() ? `You’re playing ${net.peerName}.` : 'Play a friend.';
  const scan = ctrl.source !== 'none' || net.state === 'off' ? '' : vsPeer() ? 'Now scan the paddle with your phone. The match starts when you’re both ready.' : 'While you wait, scan the paddle with your phone.';
  $('friendScan').textContent = scan;
  $('friendScan').classList.toggle('hidden', !scan);
  $('lobbyBack').lastElementChild.textContent = vsPeer() ? 'Leave the match' : net.state === 'hosting' ? 'Cancel' : 'Back';
  $('levelLabel').textContent = lobby.step === 'train' ? 'How fast should it feed you?' : 'How good is the computer?';
  updateBoard();
}
// pointed at (or tabbed to): they come up to the net
function face(who) {
  if (lobby.who === who || lobby.step !== 'pick') return;
  lobby.who = who;
  renderLobby();
}
// how good the CPU is, or how fast the ball machine: the switch by the code, or keys 1 2 3
function setLevel(n) {
  if (!ASSIST[n]) return;
  assist = ASSIST[n];
  syncOptions();
}
// no phone: play with the mouse (or M)
function useMouse() {
  if (ctrl.source === 'phone' || (vsPeer() && net.sentReady)) return;
  if (ctrl.source === 'mouse' && screenNow === 'play') return;
  ctrl.source = 'mouse';
  ctrl.settle = clock + 0.3;
  showCourt();
  if (pause.mine) {
    // the phone dropped out of a match against the CPU: it goes on with the mouse
    lobbyNote('');
    hide('lobby');
    resumeMine();
  } else paddleReady();
  if (screenNow === 'play' && !vsPeer()) banner(train.on ? DRILLS[0].name : 'Your serve', 'Sweep the mouse through the ball to hit it', 2400);
}
{
  // the page set the first step already (from the link, before this script loaded)
  const first = $('lobby').dataset.step;
  if (['pick', 'cpu', 'friend', 'train'].includes(first)) lobby.step = first;
  if (net.joinAsked) lobby.step = 'friend';
  if (lobby.step !== 'pick') lobby.who = lobby.step;
  train.on = lobby.step === 'train'; // /play?vs=train
  player.pos.set(1.5, 0, HALF_L + 0.35); // where you'll serve from: the start screen's second view is from there
  applyTrainScene();
  const q = new URLSearchParams(location.search);
  const vs = q.get('vs');
  if (vs != null) {
    q.delete('vs');
    const rest = q.toString();
    history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : ''));
  }
  for (const b of document.querySelectorAll('.foe')) {
    const who = b.dataset.who;
    b.addEventListener('pointerenter', (e) => e.pointerType !== 'touch' && face(who));
    b.addEventListener('focus', () => face(who));
    b.addEventListener('click', () => {
      setTraining(who === 'train');
      lobbyStep(who);
      if (ctrl.source !== 'none' && who !== 'friend') newMatch(); // (the paddle is in hand)
    });
  }
  $('lobbyBack').addEventListener('click', goBack);
  $('useMouse').addEventListener('click', useMouse);
  $('netWarm').addEventListener('click', () => {
    newMatch();
    toast('Your friend can still join', 3200, 'O shows the link again');
  });
  for (const h of document.querySelectorAll('#lobby h1')) h.tabIndex = -1;
  document.body.dataset.venue = venue.id;
  syncOptions();
  renderLobby();
}
function goBack() {
  if (net.state !== 'off') return leaveOnline(); // in a match, or hosting one: back to host or join
  if (phase === 'play') toLobby(); // (the phone dropped out of a match, and you've had enough of it)
  else lobbyStep('pick');
}

{
  const nameEl = $('netName');
  nameEl.value = net.name;
  nameEl.addEventListener('change', () => {
    net.name = cleanName(nameEl.value) || net.name;
    nameEl.value = net.name;
    localStorage.setItem('pb-name', net.name);
    if (net.state === 'hosting') send({ t: 'mp-name', name: net.name });
    if (vsPeer()) peerSend(helloMsg());
  });
  $('netHost').addEventListener('click', () => {
    net.msg = '';
    send({ t: 'mp-host', name: net.name });
  });
  $('netJoin').addEventListener('click', () => joinMatch($('netCode').value));
  $('netCode').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') joinMatch($('netCode').value);
  });
  $('netCancel').addEventListener('click', leaveOnline);
  $('netLeave').addEventListener('click', leaveOnline);
  $('netClose').addEventListener('click', () => toggleOnline(false));
  $('netList').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-join]');
    if (b) joinMatch(b.dataset.join);
  });
  let copiedTimer = null;
  $('netCopy').addEventListener('click', () => {
    const btn = $('netCopy');
    const text = $('netShare').textContent;
    const selectIt = () => getSelection().selectAllChildren($('netShare'));
    if (!navigator.clipboard) return selectIt(); // a page on plain http (another desktop on your Wi-Fi)
    navigator.clipboard.writeText(text).then(() => {
      btn.textContent = 'Copied';
      clearTimeout(copiedTimer);
      copiedTimer = setTimeout(() => (btn.textContent = 'Copy link'), 1800);
    }, selectIt);
  });
  // in the start screen while it shows, at the side (O) during a match
  new MutationObserver(renderOnline).observe($('lobby'), { attributes: true, attributeFilter: ['class'] });
  renderOnline();
}

// ---------------------------------------------------------------- keyboard
window.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) {
    if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); // a name or code typed: keys aren't game keys
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return; // (the browser's own)
  if (coffeeOpen()) return e.key === 'Escape' ? closeCoffee() : undefined;
  const k = e.key.toLowerCase();
  const at = document.activeElement;
  if (screenNow === 'menu' && lobby.step === 'pick' && (k === 'arrowup' || k === 'arrowdown')) {
    // up and down the three names (a TV's remote does this too)
    const all = [...document.querySelectorAll('.foe')];
    const i = all.includes(at) ? all.indexOf(at) + (k === 'arrowdown' ? 1 : -1) : all.findIndex((b) => b.dataset.who === lobby.who);
    all[clamp(i, 0, all.length - 1)].focus();
    e.preventDefault();
  } else if (at?.closest?.('.seg') && (k === 'arrowleft' || k === 'arrowright')) {
    (k === 'arrowright' ? at.nextElementSibling : at.previousElementSibling)?.focus();
  } else if (ASSIST[k]) {
    setLevel(k);
    if (!vsPeer()) echo(`${train.on ? 'Ball machine' : 'Computer'}: ${assist.name}`);
  } else if (k === 'h') {
    setZone(HIT_ZONES[(HIT_ZONES.indexOf(zone) + 1) % HIT_ZONES.length]); // cycle: smaller, then back to Large
  } else if (k === '-' || k === '_') {
    stepZone(1);
  } else if (k === '=' || k === '+') {
    stepZone(-1);
  } else if (k === 'l') {
    setVenue(VENUE_IDS[(VENUE_IDS.indexOf(venue.id) + 1) % VENUE_IDS.length]); // outdoor, indoor, round again
  } else if (k === 'v') {
    setCamera(view.mode === 'pov' ? 'chase' : 'pov');
  } else if (k === '[' || k === ']') {
    stepViewWidth(k === ']' ? 1 : -1);
  } else if (k === 'm') {
    if (screenNow === 'menu' && lobby.step === 'pick') document.querySelector('.foe.on').click();
    useMouse();
  } else if (k === 'r') {
    if (ctrl.source !== 'none') newMatch();
  } else if (k === 'g') {
    setGuide(!guide.on);
  } else if (k === 'q') {
    setGfx(GFX_TIERS[(GFX_TIERS.indexOf(gfx) + 1) % GFX_TIERS.length]); // Low, Medium, High, round again
  } else if (k === 'w' || k === 'arrowup') {
    stepCourt(1);
  } else if (k === 's' || k === 'arrowdown') {
    stepCourt(-1);
  } else if (k === 't') {
    // training (the ball machine) on or off
    if (vsPeer()) toast('Leave the online match first', 1600);
    else if (screenNow === 'menu' && lobby.step === 'pick') $('pickTrain').click();
    else setTraining(!train.on);
  } else if (k === 'n') {
    skipDrill();
  } else if (k === 'o') {
    if (screenNow === 'play') toggleOnline();
  } else if (k === 'escape') {
    if (screenNow === 'play' && netUi.open) toggleOnline(false);
    else if (screenNow === 'play') openSettings(!settingsOpen());
    else if (screenNow === 'menu' && phase === 'lobby' && net.state === 'off' && lobby.step !== 'pick') goBack();
  }
});
// (whether you're on the keyboard or the mouse: what a key does is there at once, with no movement)
window.addEventListener('keydown', () => document.documentElement.classList.add('by-key'), true);
window.addEventListener('pointerdown', () => document.documentElement.classList.remove('by-key'), true);

// mouse wheel, playing with the mouse: up = a step in, down = a step back
let wheelAt = 0;
window.addEventListener(
  'wheel',
  (e) => {
    if (ctrl.source !== 'mouse' || screenNow !== 'play' || (e.target instanceof Element && e.target.closest('.side-panel'))) return;
    const now = performance.now();
    if (now - wheelAt < 300 || Math.abs(e.deltaY) < 1) return;
    wheelAt = now;
    stepCourt(-Math.sign(e.deltaY));
  },
  { passive: true }
);

// ---------------------------------------------------------------- main loop
let last = performance.now();
let acc = 0;
const _b0 = new THREE.Vector3();
const _b1 = new THREE.Vector3();
const _p0 = new THREE.Vector3();
const _p1 = new THREE.Vector3();
const _stepEv = { bounce: false, cross: false, fence: false };

let shadowTick = 0;
let lastDraw = performance.now();

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  clock += dt;
  hitCooldown = Math.max(0, hitCooldown - dt);

  updateControl(dt);
  updatePlayer(dt);

  if (phase === 'play') {
    // no paddle readings for a while: the phone is away (asleep, or behind another app)
    if (ctrl.source === 'phone' && !pause.mine && performance.now() - ctrl.lastO > PHONE_QUIET * 1000) pauseMine('quiet');
    if (!paused()) {
      // (in the settings, the next ball waits)
      if (train.on) settingsOpen() || trainTick();
      else {
        if (clock >= cpuServeAt && !settingsOpen()) cpuServe();
        if (clock >= nextServeAt && !match.over) setupServe();
      }
    }
    if (clock >= resultAt) showResult();
    // a hard swing plays again (of the phone: the mouse is on its way to a button)
    if (screenNow === 'result' && ctrl.source === 'phone' && clock - match.overAt > 4 && ctrl.swingPeak > 9 && !coffeeOpen()) newMatch();

    acc += dt;
    const n = Math.floor(acc / DT);
    acc -= n * DT;
    for (let k = 1; k <= n; k++) {
      _p0.lerpVectors(paddlePrev, paddleNow, (k - 1) / n);
      _p1.lerpVectors(paddlePrev, paddleNow, k / n);
      _b0.set(ball.x, ball.y, ball.z);
      if (ball.state === 'live' || ball.state === 'dead') {
        stepBall(ball, DT, _stepEv);
        courtSounds(_stepEv);
        if (ball.state === 'live') (train.on ? trainRules : rules)(_stepEv);
      }
      _b1.set(ball.x, ball.y, ball.z);
      tryPlayerHit(_b0, _b1, _p0, _p1);
      if (!vsPeer() && !train.on && screenNow === 'play') updateCpu(DT);
    }
  }

  const st = stageView();
  if (st) drawStage(dt, st);
  else if (vsPeer()) drawRemote(dt);
  else if (train.on) drawMachine(dt);
  else drawCpu(dt);
  if (vsPeer()) netTick(now);
  ballFix.multiplyScalar(Math.exp(-dt * 10));
  updateBallVisuals(dt);
  updateCamera(dt);

  // Capped (a TV holds 30 far more steadily than it wobbles around 45): only the drawing waits. The
  // paddle, the physics and the camera above still run every frame the screen offers, so a swing is
  // judged just as finely as at full rate — it is the GPU that cannot keep up, not this.
  if (frameMin && now - lastDraw < frameMin) return;
  watchPace(now - lastDraw, now);
  tickVenue(Math.min(0.1, (now - lastDraw) / 1000)); // (only what is drawn: the crowd, the clouds)
  lastDraw = now;

  updateGuide();
  updateBlobs();
  watchBoard(now);
  // the shadow map is a second pass over the whole scene; on the middle tier every other frame is plenty
  if (renderer.shadowMap.enabled && !renderer.shadowMap.autoUpdate) renderer.shadowMap.needsUpdate = ++shadowTick % gfx.shadowEvery === 0;
  renderer.render(scene, camera);
  // the court fades in once, when all of it is there (or if the scenery is slow to come)
  if (!lit && (venue.board || clock > 2.5)) {
    lit = true;
    document.body.classList.add('lit');
  }
}
let lit = false;

// ---------------------------------------------------------------- start
rigA = makeRig(1.75, 1, 0.7, CPU_PADDLE_SCALE);
tableA = buildReachTable(rigA);
setPlayerHeight(172);
updateControl(0);
updatePlayer(0.016);
connect();
requestAnimationFrame(frame);

// handle for debugging from the console
window.__game = {
  ctrl,
  ball,
  rally,
  match,
  pause,
  player,
  cpu,
  view,
  onMessage,
  renderer, // renderer.info.render.calls is the per-frame cost, when a screen is struggling
  scene,
  camera,
  setGfx,
  GFX_TIERS,
  get gfx() {
    return { tier: gfx.id, step: gfxStep, drawing: gfxNote, shadows: renderer.shadowMap.enabled, capped: frameMin > 0 };
  },
  setVenue,
  get venue() {
    return { id: venue.id, loaded: !!venue.mod, board: venue.shown && JSON.parse(venue.shown) };
  },
  get phase() {
    return phase;
  },
  get rig() {
    return rigP;
  },
  get rigA() {
    return rigA;
  },
  planCpu,
  planPlayer,
  predict,
  armPose: (d, lift = null) => armPose(d, rigP, ctrl.extend, { elbow: new THREE.Vector3(), hand: new THREE.Vector3(), paddle: new THREE.Vector3(), rho: 0 }, lift),
  setAssist: (n) => setLevel(n),
  get assist() {
    return assist;
  },
  get zone() {
    return zone;
  },
  setZone: (id) => setZone(HIT_ZONES.find((z) => z.id === id)),
  setView: (id) => setViewWidth(VIEW_WIDTHS.find((w) => w.id === id)),
  get viewWidth() {
    return viewWidth;
  },
  lookDir,
  guide,
  setGuide,
  paddleNow,
  camera,
  get clock() {
    return clock;
  },
  playAt, // (a court sound by name, at a spot: see the sound section)
  get sound() {
    return { on: soundOn(), state: actx ? actx.state : 'none', rate: actx ? actx.sampleRate : 0 };
  },
  net,
  onPeer,
  newMatch,
  remPose,
  get tableP() {
    return tableP;
  },
  crouchFor,
  STANCES,
  setStance,
  stepCourt,
  airContacts,
  solveSmash,
  solveLob,
  fx,
  cpuHit,
  train,
  machine,
  setTraining,
  DRILLS,
  lobby,
  stage,
  stats,
  toLobby,
  finishTraining,
  awardPoint,
  get screen() {
    return screenNow;
  },
};

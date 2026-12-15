// Phone Pickleball — the court's sounds. Made here from scratch, not recorded: nothing to download,
// and the same on every screen. A pickleball's sounds are knocks. The hard, hollow ball against a
// stiff paddle (or the court) rings for a few hundredths of a second at a handful of pitches, with a
// burst of noise at the moment they meet. So each sound is a few ringing tones that die away fast,
// plus a filtered burst of noise. Plain functions with no browser needed: they hand back the samples,
// and game.js plays them where they happen.

// ---------------------------------------------------------------- building blocks
// the same "random" noise every time, so a sound never changes from one load to the next
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// a filter run over the samples in place: 'low' keeps what's below f, 'high' what's above, 'band' what's
// around it (narrower the higher q)
function filter(x, rate, type, f, q = 0.707) {
  const w = (2 * Math.PI * Math.min(f, rate * 0.45)) / rate;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  let b0 = alpha;
  let b1 = 0;
  let b2 = -alpha;
  if (type === 'low') {
    b0 = b2 = (1 - cw) / 2;
    b1 = 1 - cw;
  } else if (type === 'high') {
    b0 = b2 = (1 + cw) / 2;
    b1 = -(1 + cw);
  }
  const a0 = 1 + alpha;
  const a1 = -2 * cw;
  const a2 = 1 - alpha;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const y = (b0 * x[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    x[i] = y;
  }
  return x;
}

// One knock, `dur` seconds long.
//   tones:  [Hz, s, loudness]: rings at that pitch, dying away to about a third every s
//   bursts: noise through a filter ({ type, f, q }) that comes up in `rise` s and dies away like a
//           tone (`tau`); `shake` [Hz, depth] makes it rattle
//   rise:   how sharp the very start is (a hard hit is sharper than a soft one)
// Its loudest moment comes out at 0.9: game.js decides how loud each one plays.
function knock({ dur, tones = [], bursts = [], seed = 1, rise = 0.0004 }, rate) {
  const n = Math.ceil(dur * rate);
  const out = new Float32Array(n);
  for (const [f, tau, amp] of tones) {
    const w = (2 * Math.PI * f) / rate;
    const fade = Math.exp(-1 / (tau * rate));
    let env = amp;
    for (let i = 0; i < n && env > 1e-5; i++) {
      out[i] += env * Math.sin(w * i);
      env *= fade;
    }
  }
  const rand = rng(seed);
  for (const b of bursts) {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = rand() * 2 - 1;
    filter(x, rate, b.type || 'band', b.f, b.q);
    const up = b.rise || 0.0004;
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      let e = b.amp * Math.min(1, t / up) * Math.exp(-Math.max(0, t - up) / b.tau);
      if (b.shake) e *= 1 - b.shake[1] * (0.5 + 0.5 * Math.sin(2 * Math.PI * b.shake[0] * t));
      out[i] += x[i] * e;
    }
  }
  // the start comes up over `rise`, and the last few ms fade to nothing (no click at either end)
  const on = Math.max(1, Math.round(rise * rate));
  for (let i = 0; i < on; i++) out[i] *= i / on;
  const off = Math.round(0.004 * rate);
  for (let i = 0; i < off; i++) out[n - 1 - i] *= i / off;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
  if (peak > 0) for (let i = 0; i < n; i++) out[i] *= 0.9 / peak;
  return out;
}

// ---------------------------------------------------------------- the sounds
// Paddle meets ball, `h` 0 (a soft dink) .. 1 (a hard drive): the "pop", around 1.1 kHz. The harder
// the hit, the sharper its edge, the brighter and a touch higher.
function hit(h, rate, seed) {
  const up = 1 + 0.05 * h;
  return knock(
    {
      dur: 0.16,
      rise: 0.0009 - 0.0006 * h,
      seed,
      tones: [
        [390 * up, 0.014, 0.35], // the paddle's own thump
        [1090 * up, 0.022, 1], // the pop: the ball's shell ringing
        [1730 * up, 0.014, 0.45 + 0.25 * h],
        [2640 * up, 0.008, 0.2 + 0.35 * h],
        [3980 * up, 0.004, 0.06 + 0.3 * h],
      ],
      bursts: [{ type: 'band', f: 2300 + 1700 * h, q: 0.8, rise: 0.0003, tau: 0.0016 + 0.0012 * h, amp: 1.5 + 2 * h }],
    },
    rate
  );
}

// A smash: the hardest hit there is, with a crack on top and the whole arm behind it (a low whump).
function smash(rate, seed) {
  return knock(
    {
      dur: 0.24,
      rise: 0.0002,
      seed,
      tones: [
        [120, 0.04, 0.4],
        [410, 0.016, 0.45],
        [1150, 0.024, 1],
        [1820, 0.016, 0.85],
        [2760, 0.01, 0.65],
        [4150, 0.005, 0.45],
      ],
      bursts: [
        { type: 'band', f: 3600, q: 0.6, rise: 0.0002, tau: 0.003, amp: 5 }, // the crack
        { type: 'low', f: 900, q: 0.7, rise: 0.001, tau: 0.02, amp: 0.8 }, // the air it pushes
      ],
    },
    rate
  );
}

// The ball on the court, `h` 0 (a light touch) .. 1 (coming down hard): a short, duller "tok", lower
// than the paddle's pop, with a little thud of the court under it.
function bounce(h, rate, seed) {
  return knock(
    {
      dur: 0.09,
      rise: 0.0006,
      seed,
      tones: [
        [175, 0.01, 0.5],
        [640 * (1 + 0.03 * h), 0.009, 1],
        [1060, 0.006, 0.45],
        [1690, 0.0035, 0.2 + 0.25 * h],
      ],
      bursts: [{ type: 'low', f: 1900, q: 0.7, rise: 0.0003, tau: 0.0012, amp: 1.2 + h }],
    },
    rate
  );
}

// Into the net: a soft, dull thump into the mesh, and the net rattling as it gives.
function netHit(rate) {
  return knock(
    {
      dur: 0.4,
      rise: 0.002,
      seed: 21,
      tones: [
        [95, 0.07, 0.6],
        [140, 0.045, 1],
        [260, 0.02, 0.3],
      ],
      bursts: [
        { type: 'low', f: 700, q: 0.7, rise: 0.002, tau: 0.025, amp: 1.2 },
        { type: 'band', f: 1700, q: 0.7, rise: 0.006, tau: 0.08, amp: 0.7, shake: [32, 0.7] },
      ],
    },
    rate
  );
}

// Into the fence: the chain-link takes it with a thud and a jangle of loose wire.
function fenceHit(rate) {
  return knock(
    {
      dur: 0.6,
      rise: 0.001,
      seed: 41,
      tones: [
        [230, 0.025, 0.6],
        [1870, 0.09, 0.22],
        [2650, 0.07, 0.2],
        [3420, 0.06, 0.16],
        [4710, 0.05, 0.12],
      ],
      bursts: [
        { type: 'band', f: 3000, q: 1.4, rise: 0.003, tau: 0.13, amp: 1.6, shake: [23, 0.75] },
        { type: 'low', f: 600, q: 0.7, rise: 0.001, tau: 0.02, amp: 1 },
      ],
    },
    rate
  );
}

// The ball machine firing: a low thump and a puff of air, and the ball's own pop as it leaves.
function machine(rate) {
  return knock(
    {
      dur: 0.35,
      rise: 0.002,
      seed: 51,
      tones: [
        [92, 0.05, 1],
        [165, 0.03, 0.6],
        [880, 0.008, 0.25],
      ],
      bursts: [
        { type: 'low', f: 1100, q: 0.7, rise: 0.004, tau: 0.04, amp: 1.4 },
        { type: 'band', f: 1500, q: 0.5, rise: 0.015, tau: 0.05, amp: 0.5 },
      ],
    },
    rate
  );
}

// Every sound game.js plays, as lists of samples: for each, one entry per level, soft to hard (the
// hit and the bounce have levels), and each of those in two takes (different noise), so the same
// shot twice isn't quite the same sound.
export function makeSounds(rate) {
  const takes = (make) => [make(1), make(2)];
  return {
    hit: [0, 0.25, 0.5, 0.75, 1].map((h, i) => takes((t) => hit(h, rate, 10 * i + t))),
    smash: [takes((t) => smash(rate, 60 + t))],
    bounce: [0, 0.5, 1].map((h, i) => takes((t) => bounce(h, rate, 100 + 10 * i + t))),
    net: [[netHit(rate)]],
    fence: [[fenceHit(rate)]],
    machine: [[machine(rate)]],
  };
}

// The court around you, as an echo to mix in: the first few echoes on their own (the fence posts, the
// next court, a wall nearby), then a short airy tail that's gone in under half a second, darker as it
// goes. Two channels, a little different, so it spreads round you. Its level is set here (a sound
// sent in whole comes back about 7 dB quieter, spread over that time).
export function courtEcho(rate) {
  const n = Math.ceil(0.45 * rate);
  const rand = rng(77);
  const s = Math.sqrt(48000 / rate); // (the same loudness whatever the sample rate)
  return [0.94, 1.07].map((spread) => {
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / rate;
      c[i] = (rand() * 2 - 1) * 0.012 * s * Math.min(1, t / 0.015) * Math.exp(-t / 0.075);
    }
    for (const [ms, a] of [
      [9, 0.22],
      [21, 0.16],
      [34, 0.11],
      [55, 0.07],
    ]) {
      c[Math.round(((ms * spread) / 1000) * rate)] += a * (rand() < 0.5 ? -1 : 1);
    }
    return filter(c, rate, 'low', 4500, 0.6);
  });
}

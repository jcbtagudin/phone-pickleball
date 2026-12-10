// Phone Pickleball — the paddle. Streams orientation + rotation speed to the monitor.
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let code = (params.get('room') || '').toUpperCase();
  let ws = null;
  let joined = false;
  let hand = 'R';
  let heightCm = Number(localStorage.getItem('pb-height') || 170);
  let lastSend = 0;
  let rotSpeed = 0; // deg/s magnitude from devicemotion
  let stanceShown = 0; // the court spot the ladder shows: the monitor's word, or a step just sent
  let gotOrientation = false;
  let wakeLock = null;
  let armAcc = null; // arm-length measurement during the sweep: least squares of accel.y vs spin^2
  let pingId = 0;
  const pings = new Map();

  // ---------- UI helpers
  function go(step) {
    document.querySelectorAll('.step').forEach((s) => s.classList.toggle('on', s.id === `s-${step}`));
    document.body.classList.toggle('playing', step === 'play'); // shows the settings button
    closeSheet();
  }
  // settings: over the play screen, opened with the small button at the top right
  function openSheet() {
    $('sheet').classList.add('on');
    $('sheet').scrollTop = 0;
  }
  function closeSheet() {
    $('sheet').classList.remove('on');
  }
  function showCode() {
    $('codeLabel').textContent = code;
    $('sheetCode').textContent = code;
  }
  function err(msg) {
    const el = $('startErr');
    el.innerHTML = msg;
    el.classList.add('on');
  }
  function setNet(ok, text) {
    $('netDot').classList.toggle('ok', ok);
    $('netText').textContent = text;
  }
  function flash() {
    const f = $('flash');
    f.style.opacity = 0.35;
    setTimeout(() => (f.style.opacity = 0), 90);
  }

  // Buzz when the ball meets your paddle: soft hits short, hard hits longer, a hard one a double buzz,
  // a smash a big one. iPhones don't let web pages vibrate. Toggling a switch-style checkbox gives a light
  // tap there, but only on iOS 17.4 to 26.4 (later versions block it when no finger is on the screen).
  let iosTap = null;
  function buzz(power, smash = false) {
    const ms = Math.round(40 + power * 60);
    if (navigator.vibrate) {
      navigator.vibrate(smash ? [90, 40, 140] : power > 0.75 ? [ms, 45, 60] : ms);
      return;
    }
    iosHaptic();
  }
  // a light tick: a swipe that moved you
  function tick() {
    if (navigator.vibrate) navigator.vibrate(15);
    else iosHaptic();
  }
  function iosHaptic() {
    if (!iosTap) {
      iosTap = document.createElement('label');
      iosTap.setAttribute('aria-hidden', 'true');
      iosTap.style.cssText = 'position:fixed;left:-200px;top:0;opacity:0;pointer-events:none';
      const sw = document.createElement('input');
      sw.type = 'checkbox';
      sw.setAttribute('switch', '');
      sw.tabIndex = -1;
      iosTap.appendChild(sw);
      document.body.appendChild(iosTap);
    }
    try {
      iosTap.click();
    } catch {}
  }

  if (code) showCode();
  else $('codeCard').style.display = 'block';

  if (!window.isSecureContext) {
    err('This page must be opened over <b>https://</b> for motion sensors to work. Scan the QR code on the monitor again.');
  }

  // ---------- networking
  function send(msg) {
    // the paddle stream and latency checks take the direct link to the monitor when it's open
    if (rtcOpen() && (msg.t === 'o' || msg.t === 'ping')) {
      try {
        rtc.ch.send(JSON.stringify(msg));
        return;
      } catch {}
    }
    if (ws && ws.readyState === 1 && joined) ws.send(JSON.stringify(msg));
  }
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?room=${encodeURIComponent(code)}`);
    ws.onopen = () => {
      setNet(false, 'Joining…');
      ws.send(JSON.stringify({ t: 'join', code }));
    };
    ws.onclose = () => {
      joined = false;
      setNet(false, 'Reconnecting…');
      setTimeout(connect, 1200);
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
  // a keepalive, so the connection isn't dropped while the paddle talks over the direct link
  setInterval(() => {
    if (ws && ws.readyState === 1 && joined) ws.send('{"t":"ka"}');
  }, 30000);

  // ---------- the direct link to the monitor (WebRTC): the monitor offers it once this phone joins, and
  // on the same Wi-Fi (usually) the paddle's stream then skips the server, which may be far away
  const RTC_CONFIG = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }] };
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
  function onRtc(m) {
    if (m.sdp?.type === 'offer') {
      rtcStop();
      if (typeof RTCPeerConnection !== 'function') return;
      const pc = new RTCPeerConnection(RTC_CONFIG);
      rtc.pc = pc;
      pc.ondatachannel = (e) => {
        if (rtc.pc !== pc) return;
        rtc.ch = e.channel;
        e.channel.onmessage = (ev) => {
          let msg;
          try {
            msg = JSON.parse(ev.data);
          } catch {
            return;
          }
          if (msg && (msg.t === 'hit' || msg.t === 'pong')) onMessage(msg);
        };
      };
      pc.onicecandidate = (e) => {
        if (e.candidate && rtc.pc === pc) send({ t: 'rtc', ice: e.candidate.toJSON() });
      };
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' && rtc.pc === pc) rtcStop();
      };
      pc.setRemoteDescription(m.sdp)
        .then(() => {
          for (const c of rtc.early.splice(0)) pc.addIceCandidate(c).catch(() => {});
          return pc.createAnswer();
        })
        .then((answer) => pc.setLocalDescription(answer))
        .then(() => {
          if (rtc.pc === pc) send({ t: 'rtc', sdp: pc.localDescription.toJSON() });
        })
        .catch(() => {});
    } else if (m.ice && rtc.pc) {
      if (rtc.pc.remoteDescription) rtc.pc.addIceCandidate(m.ice).catch(() => {});
      else if (rtc.early.length < 50) rtc.early.push(m.ice);
    }
  }

  function onMessage(m) {
    switch (m.t) {
      case 'joined':
        joined = true;
        setNet(true, 'Connected');
        if ($('s-start').classList.contains('on')) go('body');
        // reconnect: the body setup again, and whether this is the play screen (a paused match goes on)
        else send({ t: 'setup', heightCm, hand, playing: $('s-play').classList.contains('on') });
        break;
      case 'error':
        setNet(false, 'Not connected');
        go('start');
        err(m.message);
        $('codeCard').style.display = 'block';
        ws.onclose = null;
        ws.close();
        break;
      case 'display-gone':
        rtcStop();
        setNet(false, 'Monitor closed');
        break;
      case 'rtc':
        onRtc(m);
        break;
      case 'kicked':
        rtcStop();
        ws.onclose = null;
        setNet(false, 'Disconnected');
        go('start');
        err(m.message);
        break;
      case 'sweep-progress': {
        const pct = Math.round(m.pct * 100);
        $('ringPct').textContent = `${pct}%`;
        $('ringArc').style.strokeDashoffset = 465 * (1 - m.pct);
        break;
      }
      case 'calib-done': {
        armAcc = null;
        $('calibSummary').textContent = `Arm ${Math.round(m.armLen * 100)} cm · ${m.measured ? 'measured' : 'from your height'}`;
        go('ready');
        break;
      }
      case 'hit':
        buzz(m.power || 0, !!m.smash);
        flash();
        break;
      case 'stance': // where you are on the court, from the monitor
        showStance(m.n);
        break;
      case 'guide-state':
        $('guideBtn').textContent = `Hit guide: ${m.on ? 'On' : 'Off'}`;
        break;
      case 'view-state':
        showView(m.view);
        break;
      case 'zone-state':
        showZone(m.zone);
        break;
      case 'gfx-state':
        showGfx(m.gfx);
        break;
      case 'mode-state': // training (the ball machine) or a match, from the monitor
        showMode(!!m.train);
        break;
      case 'score':
        $('you').textContent = m.you;
        $('cpu').textContent = m.cpu;
        $('oppLabel').textContent = m.opp || 'CPU';
        $('msg').textContent = m.msg || '';
        if (m.over && navigator.vibrate) navigator.vibrate([60, 60, 60]);
        break;
      case 'pong': {
        const t0 = pings.get(m.id);
        if (t0) {
          pings.delete(m.id);
          $('lat').textContent = `Latency ${Math.round(performance.now() - t0)} ms round trip${rtcOpen() ? ', direct' : ''}`;
        }
        break;
      }
    }
  }

  setInterval(() => {
    if (!joined) return;
    pingId++;
    pings.set(pingId, performance.now());
    send({ t: 'ping', id: pingId });
  }, 2000);

  // ---------- sensors
  function onOrientation(e) {
    if (e.alpha == null && e.beta == null) return;
    gotOrientation = true;
    steps.ori = { a: e.alpha || 0, b: e.beta || 0, g: e.gamma || 0 };
    const now = performance.now();
    if (now - lastSend < 12) return; // ~80 Hz cap
    lastSend = now;
    send({ t: 'o', a: +(e.alpha || 0).toFixed(2), b: +(e.beta || 0).toFixed(2), g: +(e.gamma || 0).toFixed(2), w: Math.round(rotSpeed) });
  }
  function onMotion(e) {
    const r = e.rotationRate;
    if (!r) return;
    rotSpeed = Math.hypot(r.alpha || 0, r.beta || 0, r.gamma || 0);
    const pct = Math.min(1, rotSpeed / 900);
    $('meter').style.width = `${pct * 100}%`;

    // Arm measurement: swinging around the shoulder pushes the phone outward along its long axis
    // with acceleration = radius x spin^2, so radius = accel.y / spin^2 (fitted over many samples).
    // Spin magnitude works on every browser; the sign of accel.y differs between platforms, so use abs.
    const a = e.acceleration;
    if (armAcc && a && typeof a.y === 'number') {
      const w = (rotSpeed * Math.PI) / 180;
      const w2 = w * w;
      if (w2 > 4 && w2 < 900) {
        armAcc.num += a.y * w2;
        armAcc.den += w2 * w2;
        armAcc.n++;
      }
    }
    stepMotion(e);
  }

  // ---------- steps: walk toward the screen to move up the court
  // The phone's acceleration (gravity taken out), turned to face the room: forward is toward the screen,
  // the way the phone pointed when you tapped Center. A step is the phone travelling at least ~30 cm
  // forward or back with the bump of a foot landing in it, and no swing (fast turning). It is measured
  // from a still moment to the next (the one moment its speed is known: zero), so the paddle moving about
  // in your hand, or a swing, isn't a step. Bringing the paddle back after a swing turns it a lot; a step,
  // paddle held ready, hardly turns it. Two steps' worth of travel (~85 cm) counts as two.
  const STEP = {
    gate: 150, // deg/s: turning faster than this is a swing
    block: 400, // ms after a swing before a step can start
    turn: 75, // deg: the paddle turning more than this in all while it travels is the arm, not your feet
    still: 0.5, // m/s^2: the phone is still below this...
    stillRot: 40, // ...turning slower than this (deg/s)...
    stillTime: 0.12, // ...for this long (s), once the measured speed is back near zero
    stopTime: 0.35, // s: no acceleration at speed is mid-stride; this long, and it was never a step
    start: 0.9, // m/s^2 across the floor starts a measurement...
    calm: 0.3, // ...measured back to where it rose above this, so a slow start isn't lost
    one: 0.3, // m travelled: one step
    two: 0.85, // m: two steps
    bump: 1.5, // m/s^2: the up-and-down of a foot landing
    maxTime: 1.8, // s: a measurement ends here even without a still moment
  };
  const steps = {
    on: localStorage.getItem('pb-steps') !== 'off',
    fwd: null, // toward the screen, flat, in the phone's world frame (set by Center and Recenter)
    ori: null, // the latest orientation
    gUp: 0, // accelerationIncludingGravity along "up", smoothed: +9.8 as the spec has it, -9.8 if flipped
    corr: 0, // > 0: acceleration is the same way round as accelerationIncludingGravity
    lp: [0, 0, 0], // accelerationIncludingGravity, low-passed
    seg: null, // the movement being measured
    hist: [], // the last few samples [aF, aR, aU, dt, rot], since the last swing
    quiet: 0,
    blockUntil: 0,
    lastT: 0,
  };

  // device -> world rotation from alpha, beta, gamma (the W3C order Z-X'-Y''), row by row.
  // World: x east, y north, z up (as far as this phone knows: north may be arbitrary, that's fine).
  function oriMatrix(o) {
    const d = Math.PI / 180;
    const cA = Math.cos(o.a * d), sA = Math.sin(o.a * d);
    const cB = Math.cos(o.b * d), sB = Math.sin(o.b * d);
    const cG = Math.cos(o.g * d), sG = Math.sin(o.g * d);
    return [
      cA * cG - sA * sB * sG, -sA * cB, cA * sG + sA * sB * cG,
      sA * cG + cA * sB * sG, cA * cB, sA * sG - cA * sB * cG,
      -cB * sG, sB, cB * cG,
    ];
  }

  // Center / Recenter: the top of the phone points at the screen, so that's forward
  function setForward() {
    if (!steps.ori) return;
    const R = oriMatrix(steps.ori);
    const len = Math.hypot(R[1], R[4]);
    if (len > 0.3) steps.fwd = { x: R[1] / len, y: R[4] / len };
    showStepInfo();
  }

  function stepMotion(e) {
    if (!steps.on || !steps.fwd || !steps.ori || !$('s-play').classList.contains('on')) {
      steps.seg = null;
      steps.lastT = 0;
      return;
    }
    const now = e.timeStamp || performance.now();
    const dt = steps.lastT ? Math.min(0.05, Math.max(0.004, (now - steps.lastT) / 1000)) : 0.016;
    steps.lastT = now;
    const R = oriMatrix(steps.ori);
    const g = e.accelerationIncludingGravity;
    const a = e.acceleration;
    const hasG = g && typeof g.x === 'number';
    const hasA = a && typeof a.x === 'number';
    // Some browsers report the acceleration the other way round. Gravity tells us: along "up" it
    // should read +9.8. And acceleration should move with accelerationIncludingGravity.
    let gs = 1;
    if (hasG) {
      steps.gUp += (g.x * R[6] + g.y * R[7] + g.z * R[8] - steps.gUp) * 0.05;
      gs = steps.gUp < 0 ? -1 : 1;
      if (hasA) {
        const hx = g.x - steps.lp[0], hy = g.y - steps.lp[1], hz = g.z - steps.lp[2];
        steps.lp[0] += hx * 0.1;
        steps.lp[1] += hy * 0.1;
        steps.lp[2] += hz * 0.1;
        steps.corr = steps.corr * 0.998 + (hx * a.x + hy * a.y + hz * (a.z || 0)) * dt;
      }
    }
    let lx, ly, lz;
    if (hasA) {
      const s = Math.abs(steps.corr) > 2 ? gs * Math.sign(steps.corr) : gs;
      lx = a.x * s;
      ly = a.y * s;
      lz = (a.z || 0) * s;
    } else if (hasG) {
      lx = g.x * gs - 9.81 * R[6];
      ly = g.y * gs - 9.81 * R[7];
      lz = g.z * gs - 9.81 * R[8];
    } else return;
    // into the room: forward (toward the screen), right, up
    const ex = R[0] * lx + R[1] * ly + R[2] * lz;
    const ey = R[3] * lx + R[4] * ly + R[5] * lz;
    const ez = R[6] * lx + R[7] * ly + R[8] * lz;
    const f = steps.fwd;
    detectStep(ex * f.x + ey * f.y, ex * f.y - ey * f.x, ez, rotSpeed, dt, now);
  }

  function integrate(s, aF, aR, aU, dt, rot) {
    s.t += dt;
    s.turn += rot * dt;
    s.vF += aF * dt;
    s.vR += aR * dt;
    s.dF += s.vF * dt;
    s.dR += s.vR * dt;
    s.uMin = Math.min(s.uMin, aU);
    s.uMax = Math.max(s.uMax, aU);
  }

  function detectStep(aF, aR, aU, rot, dt, now) {
    const h = steps.hist;
    if (rot > STEP.gate || now < steps.blockUntil) {
      // a swing: whatever was being measured isn't a step, and neither is the paddle coming back from it
      if (rot > STEP.gate) steps.blockUntil = now + STEP.block;
      steps.seg = null;
      steps.quiet = 0;
      h.length = 0;
      return;
    }
    steps.quiet = Math.hypot(aF, aR, aU) < STEP.still && rot < STEP.stillRot ? steps.quiet + dt : 0;
    h.push([aF, aR, aU, dt, rot]);
    if (h.length > 24) h.shift();
    let s = steps.seg;
    if (!s) {
      if (Math.hypot(aF, aR) < STEP.start) return;
      s = steps.seg = { t: 0, vF: 0, vR: 0, dF: 0, dR: 0, uMin: aU, uMax: aU, peak: 0, turn: 0, sent: 0 };
      // the movement began a moment before it was strong enough to notice: measure it from there
      let i = h.length - 1;
      while (i > 0 && Math.hypot(h[i - 1][0], h[i - 1][1]) > STEP.calm) i--;
      for (let j = i; j < h.length - 1; j++) integrate(s, ...h[j]);
    }
    integrate(s, aF, aR, aU, dt, rot);
    const speed = Math.hypot(s.vF, s.vR);
    s.peak = Math.max(s.peak, speed);
    const settled = speed < Math.max(0.15, 0.35 * s.peak);
    const ended = steps.quiet >= (settled ? STEP.stillTime : STEP.stopTime) || s.t >= STEP.maxTime;
    // forward or back (not sideways), with a foot landing, paddle steady: counted as it slows down. A step
    // ends at rest; a measurement that stops at full speed began partway through some other movement.
    const footed = s.uMax - s.uMin >= STEP.bump && Math.abs(s.dF) > 1.4 * Math.abs(s.dR) && s.turn < STEP.turn;
    if (footed && s.peak > 0.35 && speed < 0.5 * s.peak) {
      const dist = Math.abs(s.dF);
      const d = Math.sign(s.dF);
      const n = dist >= STEP.two ? 2 : dist >= STEP.one ? 1 : 0;
      // a step once counted stays counted
      while (Math.abs(s.sent) < n && (s.sent === 0 || Math.sign(s.sent) === d)) {
        s.sent += d;
        stepBy(d);
        if (navigator.vibrate) navigator.vibrate(20);
        $('stepInfo').textContent = `Last step: ${d > 0 ? 'in ▲' : 'back ▼'} · moved ${Math.round(dist * 100)} cm`;
      }
    }
    if (ended) steps.seg = null;
  }

  function showStepInfo() {
    $('stepTrackBtn').textContent = `Step tracking: ${steps.on ? 'On' : 'Off'}`;
    $('stepInfo').textContent = steps.on && !steps.fwd ? 'Recenter, pointing at the screen, to use real steps.' : '';
  }
  function showStance(n) {
    stanceShown = n;
    document.querySelectorAll('#courtSeg button').forEach((b) => b.classList.toggle('sel', Number(b.dataset.n) === n));
  }

  function armEstimate() {
    if (!armAcc || armAcc.n < 20 || armAcc.den <= 0) return null;
    return { r: Math.abs(armAcc.num) / armAcc.den, n: armAcc.n };
  }
  setInterval(() => {
    const est = armEstimate();
    if (!est) return;
    send({ t: 'arm', r: +est.r.toFixed(3), n: est.n });
    const ok = est.n >= 40 && est.r > 0.3 && est.r < 1.1;
    $('armMeasure').textContent = ok ? `Arm: ${Math.round(est.r * 100)} cm measured` : 'Arm: keep swinging…';
  }, 300);

  async function requestSensors() {
    // iOS needs an explicit permission prompt from a tap
    try {
      if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') throw new Error('Motion access was denied.');
      }
      if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
        await DeviceMotionEvent.requestPermission();
      }
    } catch (e) {
      err(`${e.message || e} On iPhone: Settings → Safari → Motion &amp; Orientation Access, then reload.`);
      return false;
    }
    window.addEventListener('deviceorientation', onOrientation);
    window.addEventListener('devicemotion', onMotion);
    return true;
  }

  async function keepAwake() {
    try {
      if ('wakeLock' in navigator) {
        wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {}
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') keepAwake();
  });

  // ---------- step 0: start
  $('startBtn').onclick = async () => {
    if (!code) {
      code = $('codeInput').value.trim().toUpperCase();
      if (code.length !== 4) return err('Enter the 4-letter code from the monitor.');
      showCode();
    }
    $('startErr').classList.remove('on');
    const ok = await requestSensors();
    if (!ok) return;
    keepAwake();
    connect();
    setTimeout(() => {
      if (!gotOrientation) err('No motion data from this phone yet. Make sure the page is on https:// and that motion sensors are allowed for this browser.');
    }, 2500);
  };

  // ---------- step 1: body
  const segBtns = document.querySelectorAll('#handSeg button');
  segBtns.forEach((b) =>
    b.addEventListener('click', () => {
      hand = b.dataset.hand;
      segBtns.forEach((x) => x.classList.toggle('sel', x === b));
    })
  );
  function renderHeight() {
    const h = Number($('height').value);
    heightCm = h;
    const totalIn = h / 2.54;
    $('hVal').textContent = `${h} cm · ${Math.floor(totalIn / 12)}′${Math.round(totalIn % 12)}″`;
    $('armVal').textContent = `Arm ≈ ${Math.round(44 * h / 100 - 7)} cm`;
  }
  $('height').value = heightCm;
  $('height').oninput = renderHeight;
  renderHeight();
  $('bodyNext').onclick = () => {
    localStorage.setItem('pb-height', heightCm);
    send({ t: 'setup', heightCm, hand });
    go('center');
  };

  // ---------- step 2: center
  $('centerBtn').onclick = () => {
    send({ t: 'center' });
    setForward();
    if (navigator.vibrate) navigator.vibrate(30);
    go('sweep');
  };

  // ---------- step 3: sweep
  $('sweepBtn').onclick = () => {
    armAcc = { num: 0, den: 0, n: 0 };
    $('armMeasure').textContent = 'Arm: waiting for motion…';
    send({ t: 'sweep', on: true });
    $('sweepBtn').style.display = 'none';
    $('sweepDone').style.display = 'block';
  };
  $('sweepDone').onclick = () => {
    const est = armEstimate();
    if (est) send({ t: 'arm', r: +est.r.toFixed(3), n: est.n });
    send({ t: 'sweep', on: false });
  };

  // ---------- step 4/5
  $('playBtn').onclick = () => {
    send({ t: 'ready' });
    go('play');
  };
  $('redoBtn').onclick = $('recalBtn').onclick = () => {
    armAcc = null;
    $('armMeasure').textContent = 'Arm: waiting for motion…';
    $('sweepBtn').style.display = 'block';
    $('sweepDone').style.display = 'none';
    $('ringPct').textContent = '0%';
    $('ringArc').style.strokeDashoffset = 465;
    go('body');
  };
  // in Settings: point the phone at the screen, tap, and you're back on the court
  $('recenter').onclick = () => {
    send({ t: 'center' });
    setForward();
    if (navigator.vibrate) navigator.vibrate(25);
    closeSheet();
  };
  $('restartBtn').onclick = () => send({ t: 'restart' });

  // Thumb swipe anywhere on the play screen, no need to look: up the screen (toward the monitor) is a
  // step in, down a step back. It counts the moment the thumb has moved far enough, without waiting for
  // it to lift, and a thumb resting on the screen can swipe too. A slow slide isn't a swipe, and nor is
  // a thumb sliding about while you swing. One stroke is one step, however long: the next begins when
  // the thumb lifts, pauses or turns back.
  const SWIPE = {
    min: 36, // px along the phone
    window: 400, // ms: ...within this long
    ratio: 1.2, // along : across
    swing: 300, // deg/s: the phone turning faster than this is a swing
    pause: 150, // ms without moving ends a stroke
    back: 10, // px back the other way ends one too
  };
  const swipe = { id: null, hist: [], lock: 0, ext: 0, done: false };
  const playEl = $('s-play');

  // a step: to the monitor, and shown here at once (the monitor's answer puts the ladder right if it can't)
  function stepBy(d) {
    send({ t: 'step', d });
    flashArrow(d);
    const last = document.querySelectorAll('#courtSeg button').length - 1;
    showStance(Math.max(0, Math.min(last, stanceShown + d)));
  }

  // court position: a thumb swipe (below), a tap on a spot, or a real step (felt by the phone, above)
  document.querySelectorAll('#courtSeg button').forEach((b) => {
    b.addEventListener('click', () => {
      if (swipe.done) return; // the end of a swipe, not a tap
      const n = Number(b.dataset.n);
      send({ t: 'step', to: n });
      showStance(n);
      tick();
    });
  });
  // the arrow you swiped (or stepped) lights up for a moment
  function flashArrow(d) {
    const el = $(d > 0 ? 'arrowUp' : 'arrowDown');
    el.classList.add('hit');
    clearTimeout(el.hitTimer);
    el.hitTimer = setTimeout(() => el.classList.remove('hit'), 120);
  }
  // hist: the thumb's last moments, [time, x, y, phone turning speed], back to the last one before the
  // window. lock: the step this stroke made (+1 / -1), ext: how far up (or down) the stroke has gone.
  function trackSwipe(e) {
    if (e.pointerId !== swipe.id) return;
    const now = performance.now();
    const s = [now, e.clientX, e.clientY, rotSpeed];
    const last = swipe.hist[swipe.hist.length - 1];
    if (swipe.lock) {
      const back = swipe.lock > 0 ? s[2] - swipe.ext : swipe.ext - s[2];
      if (now - last[0] < SWIPE.pause && back < SWIPE.back) {
        // the stroke that made the last step, still going
        swipe.ext = swipe.lock > 0 ? Math.min(swipe.ext, s[2]) : Math.max(swipe.ext, s[2]);
        swipe.hist = [s];
        return;
      }
      swipe.lock = 0; // it paused or turned back: a new stroke, from there
      swipe.hist = [last, s];
    } else {
      swipe.hist.push(s);
      while (swipe.hist.length > 2 && now - swipe.hist[1][0] > SWIPE.window) swipe.hist.shift();
    }
    const h = swipe.hist;
    const dx = s[1] - h[0][1];
    const dy = s[2] - h[0][2];
    if (Math.abs(dy) < SWIPE.min || Math.abs(dy) < SWIPE.ratio * Math.abs(dx)) return;
    if (h.some((q) => q[3] > SWIPE.swing)) return; // mid-swing
    const d = dy < 0 ? 1 : -1;
    Object.assign(swipe, { lock: d, ext: s[2], done: true, hist: [s] });
    stepBy(d);
    tick();
  }
  playEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    Object.assign(swipe, { id: e.pointerId, hist: [[performance.now(), e.clientX, e.clientY, rotSpeed]], lock: 0, done: false });
  });
  playEl.addEventListener('pointermove', trackSwipe);
  playEl.addEventListener('pointerup', (e) => {
    trackSwipe(e);
    if (e.pointerId === swipe.id) swipe.id = null;
  });
  playEl.addEventListener('pointercancel', (e) => {
    if (e.pointerId === swipe.id) swipe.id = null;
  });

  // settings, over the play screen
  $('settingsBtn').onclick = openSheet;
  $('sheetClose').onclick = $('sheetDone').onclick = closeSheet;
  $('stepTrackBtn').onclick = () => {
    steps.on = !steps.on;
    steps.seg = null;
    localStorage.setItem('pb-steps', steps.on ? 'on' : 'off');
    showStepInfo();
  };
  showStepInfo();
  $('guideBtn').onclick = () => send({ t: 'guide' }); // the monitor toggles it and replies with guide-state

  // training: a warm-up with the ball machine in place of a match; the monitor switches and replies with mode-state
  let training = false;
  function showMode(on) {
    training = on;
    $('trainBtn').textContent = `Training: ${on ? 'On' : 'Off'}`;
    $('restartBtn').textContent = on ? 'Restart warm-up' : 'New match';
  }
  $('trainBtn').onclick = () => send({ t: 'mode', train: !training });

  // hit zone size: Large .. Tiny; the monitor keeps the setting and replies with zone-state
  const zoneBtns = document.querySelectorAll('#zoneSeg button');
  function showZone(id) {
    zoneBtns.forEach((x) => x.classList.toggle('sel', x.dataset.zone === id));
  }
  zoneBtns.forEach((b) =>
    b.addEventListener('click', () => {
      showZone(b.dataset.zone);
      send({ t: 'zone', zone: b.dataset.zone });
    })
  );

  // view: how much the monitor's first-person camera takes in; the monitor keeps it and replies with view-state
  const viewBtns = document.querySelectorAll('#viewSeg button');
  function showView(id) {
    viewBtns.forEach((x) => x.classList.toggle('sel', x.dataset.view === id));
  }
  viewBtns.forEach((b) =>
    b.addEventListener('click', () => {
      showView(b.dataset.view);
      send({ t: 'view', view: b.dataset.view });
    })
  );

  // graphics quality on the big screen: a smart TV wants Low. The monitor picks a tier by itself and
  // eases it down if frames are slow, so this is for overriding that; it keeps the setting and replies
  // with gfx-state.
  const gfxBtns = document.querySelectorAll('#gfxSeg button');
  function showGfx(id) {
    gfxBtns.forEach((x) => x.classList.toggle('sel', x.dataset.gfx === id));
  }
  gfxBtns.forEach((b) =>
    b.addEventListener('click', () => {
      showGfx(b.dataset.gfx);
      send({ t: 'gfx', gfx: b.dataset.gfx });
    })
  );
})();

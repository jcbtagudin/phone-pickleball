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
  let felt = null; // a step the phone felt and sent, until the monitor says whether it took it: { d, at, cm }
  let gotOrientation = false;
  let wakeLock = null;
  let armAcc = null; // arm-length measurement during the sweep: least squares of accel.y vs spin^2
  let pingId = 0;
  const pings = new Map();
  let oneWay = null; // ms to the monitor: half the last round trip (it carries the paddle ahead by that much)
  let curQ = null; // [x, y, z, w]: which way the phone is turned (phone -> room, z up), as last sent
  let sensorLive = false; // the orientation sensor is giving readings (else deviceorientation's angles)
  let motionT = 0;
  let reachInfo = ''; // what the reach step measured, for the summary
  let started = false; // the motion sensors are on (Connect paddle was tapped, and allowed)
  let setupDone = false; // set up on a screen once: another screen's game then needs only Center (see joinRoom)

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
  // The connection to the game with this code. Only the newest one counts: another game's code (scanned,
  // see joinRoom) drops the last connection, and its reconnecting, for good.
  let retry = 0;
  function connect() {
    leaveGame();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws?room=${encodeURIComponent(code)}`);
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      setNet(false, 'Joining…');
      sock.send(JSON.stringify({ t: 'join', code }));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      joined = false;
      setNet(false, 'Reconnecting…');
      retry = setTimeout(connect, 1200);
    };
    sock.onmessage = (e) => {
      if (ws !== sock) return;
      let m;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      onMessage(m);
    };
  }
  function leaveGame() {
    clearTimeout(retry);
    const old = ws;
    ws = null;
    joined = false;
    if (old) {
      old.onclose = null;
      try {
        old.close(1000, 'Left');
      } catch {}
    }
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
        $('gone').classList.remove('on');
        if (newScreen) newScreenSetup(); // another screen's game, scanned: its setup, short
        else if ($('s-start').classList.contains('on')) go('body');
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
        $('gone').classList.add('on'); // its new game has a new code: scan it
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
        $('codeCard').style.display = 'block'; // (to scan or type another code)
        break;
      case 'sweep-progress': {
        const pct = Math.round(m.pct * 100);
        $('ringPct').textContent = `${pct}%`;
        $('ringArc').style.strokeDashoffset = 465 * (1 - m.pct);
        break;
      }
      case 'reach-progress':
        if ($('s-reach').classList.contains('on')) {
          showReachRing(m.pct || 0);
          $('reachMeasure').textContent = 'Keep going: in to your chest, out straight';
        }
        break;
      case 'reach-done':
        if (!$('s-reach').classList.contains('on')) break;
        reachInfo = m.ok ? ` · reach ${m.cm} cm` : '';
        showReachRing(1);
        if (navigator.vibrate) navigator.vibrate(30);
        go('sweep');
        break;
      case 'calib-done': {
        armAcc = null;
        setupDone = true;
        // the arm as the sweep measured it, for another screen (see quickSetup): the monitor blends it
        // with your height, so it gets the measurement, not the result
        if (Number.isFinite(m.measured)) localStorage.setItem('pb-arm-r', String(m.measured));
        else localStorage.removeItem('pb-arm-r');
        $('calibSummary').textContent = `Arm ${Math.round(m.armLen * 100)} cm · ${m.measured ? 'measured' : 'from your height'}${carried ? ' · setup carried over' : reachInfo}`;
        carried = false;
        go('ready');
        break;
      }
      case 'hit':
        buzz(m.power || 0, !!m.smash);
        flash();
        break;
      case 'stance': // where you are on the court, from the monitor
        // a step the phone felt, and the monitor took it (not your arm): show it now
        if (felt && performance.now() - felt.at < 1500 && m.n !== stanceShown) {
          flashArrow(felt.d);
          if (navigator.vibrate) navigator.vibrate(20);
          $('stepInfo').textContent = `Last step: ${felt.d > 0 ? 'in ▲' : 'back ▼'} · moved ${felt.cm} cm`;
          felt = null;
        }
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
      case 'venue-state': // outdoor or the indoor arena, from the monitor (also when it's changed there)
        showVenue(m.venue);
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
          oneWay = Math.round((performance.now() - t0) / 2);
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
    send(oneWay == null ? { t: 'ping', id: pingId } : { t: 'ping', id: pingId, l: oneWay });
  }, 2000);

  // ---------- sensors
  // Each reading the monitor gets: which way the phone is turned, as a quaternion (phone -> room, z up),
  // when (this page's clock, ms), how fast it turns (deg/s), and how far it has travelled (mm, see
  // trackReach). Android's orientation sensor gives the quaternion itself; otherwise it is made from
  // deviceorientation's three angles, which wobble near upright on their own but not put together.
  function pushPose(q, now) {
    curQ = q;
    gotOrientation = true;
    if (now - lastSend < 12) return; // ~80 Hz cap
    lastSend = now;
    const msg = { t: 'o', q: q.map((v) => +v.toFixed(5)), w: Math.round(rotSpeed), ts: Math.round(now * 10) / 10 };
    if (reach.on) {
      msg.p = reach.p.map((v) => Math.round(v * 1000));
      msg.sg = reach.seg;
      if (reach.swung || reach.junkSeg === reach.seg) msg.sw = 1; // a swing, a knock or a bad count in this movement: it doesn't count
      if (reach.stepSeg === reach.seg) {
        msg.sx = reach.seg; // that movement felt like a step (see detectStep)...
        msg.sd = reach.stepDir; // ...this way (+1 toward the screen)
      }
    }
    send(msg);
  }
  function qmul(a, b) {
    return [
      a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
      a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
      a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
      a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
    ];
  }
  // alpha, beta, gamma (the W3C order: Z, then X', then Y'') -> quaternion
  function eulerQuat(o) {
    const h = Math.PI / 360; // degrees -> half the angle, in radians
    const z = [0, 0, Math.sin(o.a * h), Math.cos(o.a * h)];
    const x = [Math.sin(o.b * h), 0, 0, Math.cos(o.b * h)];
    const y = [0, Math.sin(o.g * h), 0, Math.cos(o.g * h)];
    return qmul(qmul(z, x), y);
  }
  // a vector in the phone's own axes -> the room's
  function rotateVec(q, x, y, z) {
    const tx = 2 * (q[1] * z - q[2] * y);
    const ty = 2 * (q[2] * x - q[0] * z);
    const tz = 2 * (q[0] * y - q[1] * x);
    return [x + q[3] * tx + (q[1] * tz - q[2] * ty), y + q[3] * ty + (q[2] * tx - q[0] * tz), z + q[3] * tz + (q[0] * ty - q[1] * tx)];
  }
  function startOrientationSensor() {
    if (typeof RelativeOrientationSensor !== 'function') return;
    try {
      const s = new RelativeOrientationSensor({ frequency: 60, referenceFrame: 'device' });
      s.addEventListener('reading', () => {
        const q = s.quaternion;
        if (!q || q.length !== 4 || !(Math.abs(q[3]) <= 1)) return;
        sensorLive = true;
        pushPose([q[0], q[1], q[2], q[3]], performance.now());
      });
      s.addEventListener('error', () => {
        sensorLive = false; // deviceorientation carries on alone
      });
      s.start();
    } catch {
      sensorLive = false;
    }
  }

  function onOrientation(e) {
    if (e.alpha == null && e.beta == null) return;
    gotOrientation = true;
    steps.ori = { a: e.alpha || 0, b: e.beta || 0, g: e.gamma || 0 };
    if (!sensorLive) pushPose(eulerQuat(steps.ori), performance.now());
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
    const now = e.timeStamp || performance.now();
    const dt = motionT ? Math.min(0.05, Math.max(0.004, (now - motionT) / 1000)) : 0.016;
    motionT = now;
    const l = linearAccel(e, dt);
    if (!l) return;
    trackReach(l, dt);
    stepMotion(l, dt, now);
  }

  // The phone's own acceleration, gravity taken out, in its own axes. Some browsers report it the other
  // way round. Gravity tells us: along "up" it should read +9.8. And acceleration should move with
  // accelerationIncludingGravity.
  function linearAccel(e, dt) {
    const g = e.accelerationIncludingGravity;
    const a = e.acceleration;
    const hasG = g && typeof g.x === 'number';
    const hasA = a && typeof a.x === 'number';
    const R = steps.ori ? oriMatrix(steps.ori) : null;
    let gs = 1;
    if (hasG && R) {
      steps.gUp += (g.x * R[6] + g.y * R[7] + g.z * R[8] - steps.gUp) * 0.05;
      gs = steps.gUp < 0 ? -1 : 1;
    }
    if (hasG && hasA) {
      const hx = g.x - steps.lp[0], hy = g.y - steps.lp[1], hz = g.z - steps.lp[2];
      steps.lp[0] += hx * 0.1;
      steps.lp[1] += hy * 0.1;
      steps.lp[2] += hz * 0.1;
      steps.corr = steps.corr * 0.998 + (hx * a.x + hy * a.y + hz * (a.z || 0)) * dt;
    }
    if (hasA) {
      const s = Math.abs(steps.corr) > 2 ? gs * Math.sign(steps.corr) : gs;
      return [a.x * s, a.y * s, (a.z || 0) * s];
    }
    if (hasG && R) return [g.x * gs - 9.81 * R[6], g.y * gs - 9.81 * R[7], g.z * gs - 9.81 * R[8]];
    return null;
  }

  // ---------- reach: how far the phone travels, so the paddle comes in when you pull it in to your body
  // The phone can't see where it is, but it feels every move: its acceleration, turned into the room
  // and added up twice, is how far it went. Each movement is added up from one still moment to the next.
  // At the still moment the phone isn't moving, so the speed the count has left then is error that
  // built up over the movement (the sensor is never exact): it goes back to zero, and the distance that
  // error added comes off too. Much speed left means the count went wrong (a reading that was out, or
  // a turn too quick to follow), and that movement doesn't count at all. A swing is left to the monitor
  // (it straightens the arm): mid-swing the readings are too big to add up well, and after one, until
  // the phone next comes to rest, its speed isn't known (it was moving fast when the adding up stopped),
  // so nothing is added up then either. The monitor turns the distance into where your hand is: how far
  // out your arm is, from what it measured while you pulled in and pushed out, and the rest of the move
  // (sideways, up, down) as it is. Each movement (rest to rest) has a number, so a step, a swing or a
  // count gone wrong can take its back.
  const REACH = {
    // deg/s: turning faster than this is a swing (as the monitor has it). Pulling the phone in to your
    // chest tips it up quickly too (300-450 deg/s when it's quick), but slower than a swing: measured.
    swing: 500,
    // A stop is told from the acceleration smoothed over this long (s): a hand's tremor and the sensor's
    // noise average out, a real move's push and brake don't...
    smooth: 0.08,
    // ...the phone is still below this much of it (m/s^2), less by stillDrop per m/s the count says it is
    // going (but at least stillMin): in the middle of a slow, smooth move the acceleration is near zero
    // too, and that isn't a stop. A movement that has gone on for `long` takes any calm moment for a
    // stop (below stillLong): the count is never stuck going because of a reading that is a little out...
    still: 0.35,
    stillDrop: 0.8,
    stillMin: 0.12,
    stillLong: 0.45,
    stillRot: 35, // ...turning slower than this (deg/s)...
    stillTime: 0.1, // ...for this long (s)...
    stillPerSpeed: 2, // ...and this much longer (s) per m/s the count says it is going...
    stillMax: 0.8, // ...but never longer than this (s)
    biasRate: 0.006, // per reading at rest: how quickly it learns what "no acceleration" reads (~3 s)
    // m/s^2 (smoothed): a movement began where the acceleration rose past this, a moment before it was
    // clear that it had: a slow, gentle start is added up too
    start: 0.08,
    long: 2.5, // s (see stillLong)
    // m/s: stopping with more speed than this left, the count went wrong: that movement doesn't count
    // (a good one is out by 0.2 at most)
    junk: 0.35,
    // m/s: faster than a hand takes the phone without swinging it (a snap to your chest is ~2.5): a knock
    // or a jolt (or a reading that went wrong), not a move. That movement isn't counted, as with a swing.
    maxSpeed: 4,
  };
  const reach = { on: false, v: [0, 0, 0], p: [0, 0, 0], bias: [0, 0, 0], lp: [0, 0, 0], hist: [], still: 0, seg: 0, moving: false, stepSeg: -1, stepDir: 0, swung: false, junkSeg: -1, t: 0 };
  // one reading's worth: w the acceleration (room axes), dt how long it lasted
  function addUp(w, dt) {
    const v = reach.v;
    reach.t += dt;
    for (let i = 0; i < 3; i++) v[i] += w[i] * dt;
    if (Math.hypot(v[0], v[1], v[2]) > REACH.maxSpeed) {
      v[0] = v[1] = v[2] = 0;
      reach.swung = true; // (counted no further, until it next comes to rest)
      return;
    }
    for (let i = 0; i < 3; i++) reach.p[i] += v[i] * dt;
  }
  function trackReach(l, dt) {
    if (!curQ) return;
    reach.on = true;
    const v = reach.v;
    const b = reach.bias;
    if (rotSpeed > REACH.swing) {
      // (a swing from rest is a movement of its own: the one before it, that ended at rest, still counts)
      if (!reach.moving) {
        reach.moving = true;
        reach.seg++;
        reach.t = 0;
      }
      v[0] = v[1] = v[2] = 0;
      reach.still = 0;
      reach.swung = true;
      reach.hist.length = 0;
      return;
    }
    const ax = l[0] - b[0], ay = l[1] - b[1], az = l[2] - b[2];
    const w = rotateVec(curQ, ax, ay, az);
    const lp = reach.lp;
    const k = 1 - Math.exp(-dt / REACH.smooth);
    for (let i = 0; i < 3; i++) lp[i] += (w[i] - lp[i]) * k;
    const acc = Math.hypot(lp[0], lp[1], lp[2]);
    const speed = Math.hypot(v[0], v[1], v[2]);
    const calm = reach.moving && reach.t > REACH.long ? REACH.stillLong : Math.max(REACH.stillMin, REACH.still - REACH.stillDrop * speed);
    const quiet = acc < calm && rotSpeed < REACH.stillRot;
    reach.still = quiet ? reach.still + dt : 0;
    if (reach.still >= Math.min(REACH.stillMax, REACH.stillTime + REACH.stillPerSpeed * speed)) {
      // Stopped. The speed the count still has grew, a little at a time, over the movement: on average
      // it was out by half that all along, so that much distance comes off too. (It takes a long calm
      // moment to call it a stop when the count says the phone is going fast: then it really stopped.)
      if (reach.moving && !reach.swung) {
        if (speed > REACH.junk) reach.junkSeg = reach.seg;
        else for (let i = 0; i < 3; i++) reach.p[i] -= (v[i] * reach.t) / 2;
      }
      v[0] = v[1] = v[2] = 0;
      reach.moving = false;
      reach.swung = false;
      // The last moments at rest, to look back over when it starts moving. At rest it reads what "no
      // acceleration" is on this phone, to take off from then on, but only from moments that turned out
      // to be at rest: the start of a gentle move is quiet too.
      const h = reach.hist;
      h.push([w[0], w[1], w[2], dt, acc, l[0], l[1], l[2]]);
      if (h.length > 30) {
        const r = h.shift();
        for (let i = 0; i < 3; i++) b[i] = Math.max(-0.4, Math.min(0.4, b[i] + (r[5 + i] - b[i]) * REACH.biasRate));
      }
      return;
    }
    if (reach.swung) return; // a swing ended and the phone hasn't stopped since: its speed isn't known
    if (!reach.moving) {
      reach.moving = true;
      reach.seg++;
      reach.t = 0;
      // it began a moment ago, where the acceleration rose: add that part up too
      const h = reach.hist;
      let i = h.length;
      while (i > 0 && h[i - 1][4] > REACH.start) i--;
      for (let j = i; j < h.length && !reach.swung; j++) addUp(h[j], h[j][3]);
      h.length = 0;
    }
    // (a movement the phone took for a step is still added up: the monitor decides whether it was your
    // feet or your arm, from whether it stayed level and how far your arm could have taken the phone)
    if (!reach.swung) addUp(w, dt);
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
    // deg: the paddle turning more than this in all while it travels is the arm, not your feet (pulling
    // it in to your chest tips it up a lot; a step, paddle held ready, hardly turns it). The monitor
    // tells the rest apart: see judgeStep in game.js.
    turn: 40,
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

  // l: the phone's acceleration without gravity, in its own axes (see linearAccel)
  function stepMotion(l, dt, now) {
    if (!steps.on || !steps.fwd || !steps.ori || !$('s-play').classList.contains('on')) {
      steps.seg = null;
      return;
    }
    const R = oriMatrix(steps.ori);
    const [lx, ly, lz] = l;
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
        // It felt like your feet moved the phone, not your arm. Pulling the phone in to your chest (or
        // pushing it out) can feel much the same, so the monitor decides (a step stays level; a hand
        // coming in drops). It answers with where you are, and that's when it buzzes (see 'stance').
        reach.stepSeg = reach.seg;
        reach.stepDir = d;
        send({ t: 'step', d, sg: reach.seg });
        felt = { d, at: performance.now(), cm: Math.round(dist * 100) };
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
    startOrientationSensor();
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
    // a code typed in (or scanned) goes; with none, the one this page has (after an error: the same again)
    const typed = $('codeInput').value.trim().toUpperCase();
    if (typed && $('codeCard').style.display !== 'none') {
      if (typed.length !== 4) return err('Enter the 4-letter code from the monitor.');
      code = typed;
      showCode();
      try {
        history.replaceState(null, '', `${location.pathname}?room=${code}`); // (a reload comes back to this game)
      } catch {}
    } else if (!code) return err('Enter the 4-letter code from the monitor.');
    $('startErr').classList.remove('on');
    const ok = await requestSensors();
    if (!ok) return;
    started = true;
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
    if (quick) return quickSetup(); // another screen's game: the rest carries over
    // next, how far your hand goes in and out (a phone that can't feel its own movement skips it)
    if (reach.on) {
      showReachRing(0);
      $('reachMeasure').textContent = 'Reach: waiting for movement…';
      send({ t: 'reach', on: true });
      go('reach');
    } else go('sweep');
  };

  // ---------- step 3: reach (the monitor counts the movements and says when it's done)
  function showReachRing(pct) {
    $('reachPct').textContent = `${Math.round(pct * 100)}%`;
    $('reachArc').style.strokeDashoffset = 465 * (1 - pct);
  }
  $('reachSkip').onclick = () => {
    send({ t: 'reach', on: false });
    reachInfo = '';
    go('sweep');
  };

  // ---------- step 4: sweep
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
  // the setup from the top: Redo setup, Recalibrate, and another screen's game joined mid-setup
  function resetSetup() {
    armAcc = null;
    $('armMeasure').textContent = 'Arm: waiting for motion…';
    $('sweepBtn').style.display = 'block';
    $('sweepDone').style.display = 'none';
    $('ringPct').textContent = '0%';
    $('ringArc').style.strokeDashoffset = 465;
    showReachRing(0);
    reachInfo = '';
    quick = false;
    $('centerNote').style.display = 'none';
    go('body');
  }
  $('redoBtn').onclick = $('recalBtn').onclick = () => resetSetup();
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

  // venue: the park court or an indoor arena (a crowd, lights). A tap switches to the other; the monitor
  // keeps it and replies with venue-state, as it does when it's changed there (its L key, its start screen).
  const VENUE_NAMES = { outdoor: 'Outdoor', indoor: 'Indoor arena' };
  let venueId = 'outdoor';
  function showVenue(id) {
    if (!VENUE_NAMES[id]) return;
    venueId = id;
    $('venueBtn').textContent = `Venue: ${VENUE_NAMES[id]}`;
  }
  $('venueBtn').onclick = () => {
    const next = venueId === 'indoor' ? 'outdoor' : 'indoor';
    showVenue(next);
    send({ t: 'venue', venue: next });
  };

  // ---------- another screen's game: its code scanned (or typed) here, so the setup carries over
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // the game codes' letters, as in worker/protocol.js
  const isCode = (s) => s.length === 4 && [...s].every((c) => CODE_CHARS.includes(c));
  let newScreen = false; // joining a scanned game: on 'joined', its setup (short: see newScreenSetup)
  let quick = false; // Center is all the setup this screen needs
  let carried = false; // the last setup was carried over (for the summary)
  const scan = { on: false, stream: null, timer: 0, reader: null, noNative: false, other: null, say: 0, passed: null };
  const SCAN_HINT = 'Hold it inside the square. Closer if it won’t read.';

  // what a scan says: a bare code, or a phone page's address with one -> { code, origin }, or null
  function parseScan(text) {
    const t = String(text || '').trim();
    if (isCode(t.toUpperCase())) return { code: t.toUpperCase(), origin: location.origin };
    let u;
    try {
      u = new URL(t);
    } catch {
      return null;
    }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !/^\/phone(\.html)?\/?$/.test(u.pathname)) return null;
    const c = (u.searchParams.get('room') || '').toUpperCase();
    return isCode(c) ? { code: c, origin: u.origin } : null;
  }
  function scanSay(text, ms) {
    $('scanStatus').textContent = text;
    clearTimeout(scan.say);
    if (ms) scan.say = setTimeout(() => scan.on && ($('scanStatus').textContent = SCAN_HINT), ms);
  }
  function stopTracks(stream) {
    if (stream) for (const t of stream.getTracks()) t.stop();
  }
  async function openScanner() {
    if (scan.on) return;
    Object.assign(scan, { on: true, other: null });
    closeSheet();
    $('scanner').classList.add('on');
    $('scanOther').classList.remove('on');
    $('scanStatus').classList.remove('off');
    $('scanFrame').classList.remove('got');
    $('scanCode').value = '';
    scanSay('Starting the camera…');
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return scanSay('No camera here. Type the code from the big screen instead.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
      if (!scan.on) return stopTracks(stream);
      scan.stream = stream;
      const v = $('scanVideo');
      v.srcObject = stream;
      await v.play().catch(() => {});
      scanSay(SCAN_HINT);
      nextScan();
    } catch (e) {
      if (scan.on) scanSay(e && e.name === 'NotAllowedError' ? 'The camera is blocked for this page. Allow it, or type the code below.' : 'No camera. Type the code from the big screen below.');
    }
  }
  function closeScanner() {
    if (!scan.on) return;
    scan.on = false;
    clearTimeout(scan.timer);
    clearTimeout(scan.say);
    stopTracks(scan.stream);
    scan.stream = null;
    $('scanVideo').srcObject = null;
    $('scanner').classList.remove('on');
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') closeScanner(); // (the camera off whenever the page is away)
  });

  // reads QR codes: the browser's own reader where it has one (Android), else qr-scan.js, loaded now
  async function qrReader() {
    if (scan.reader) return scan.reader;
    if (!scan.noNative && typeof BarcodeDetector === 'function') {
      try {
        const formats = BarcodeDetector.getSupportedFormats ? await BarcodeDetector.getSupportedFormats() : ['qr_code'];
        if (formats.includes('qr_code')) return (scan.reader = { det: new BarcodeDetector({ formats: ['qr_code'] }) });
      } catch {}
    }
    const mod = await import('/qr-scan.js');
    return (scan.reader = { decode: mod.decodeQR });
  }
  // the picture inside the square on screen (and a little round it), at most 640 pixels across
  const scanCanvas = document.createElement('canvas');
  let scanCtx = null;
  function scanCrop(v) {
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const view = v.getBoundingClientRect();
    const box = $('scanFrame').getBoundingClientRect();
    const k = Math.max(view.width / vw, view.height / vh); // screen px a video px (the video covers the screen)
    const ox = view.left + (view.width - vw * k) / 2;
    const oy = view.top + (view.height - vh * k) / 2;
    const side = Math.min((box.width / k) * 1.25, vw, vh);
    const sx = Math.max(0, Math.min(vw - side, (box.left + box.width / 2 - ox) / k - side / 2));
    const sy = Math.max(0, Math.min(vh - side, (box.top + box.height / 2 - oy) / k - side / 2));
    const n = Math.max(40, Math.min(640, Math.round(side)));
    if (scanCanvas.width !== n) scanCanvas.width = scanCanvas.height = n;
    scanCtx = scanCtx || scanCanvas.getContext('2d', { willReadFrequently: true });
    scanCtx.drawImage(v, sx, sy, side, side, 0, 0, n, n);
    return scanCtx.getImageData(0, 0, n, n);
  }
  function nextScan() {
    clearTimeout(scan.timer);
    if (scan.on && !scan.other) scan.timer = setTimeout(scanFrame, 110); // about 9 a second
  }
  async function scanFrame() {
    const v = $('scanVideo');
    if (!scan.on || scan.other) return;
    if (v.readyState < 2 || !v.videoWidth) return nextScan();
    let texts = [];
    try {
      const reader = await qrReader();
      if (reader.det) {
        try {
          texts = (await reader.det.detect(v)).map((c) => c.rawValue);
        } catch {
          Object.assign(scan, { noNative: true, reader: null }); // it can't here: qr-scan.js from now on
        }
      } else {
        const img = scanCrop(v);
        const t = reader.decode(img.data, img.width, img.height);
        if (t != null) texts = [t];
      }
    } catch {}
    if (!scan.on) return;
    if (texts.length) {
      const hit = texts.map(parseScan).find(Boolean);
      const p = scan.passed; // (another server's code you said no to, still in view: not asked again for a bit)
      if (hit && !(p && p.key === hit.origin + hit.code && performance.now() < p.until)) return scanned(hit);
      if (!hit) scanSay('Not a Phone Pickleball code', 1500);
    }
    nextScan();
  }
  // A game's code, read. This page's server: joined here. Another one (the website, or the computer's
  // own server): asked first, as it's another page and the setup starts again there.
  function scanned(hit) {
    if (hit.origin !== location.origin) {
      scan.other = hit;
      $('scanOtherText').textContent = `That code is for ${new URL(hit.origin).host}. Open it? The setup starts again there.`;
      $('scanOther').classList.add('on');
      $('scanStatus').classList.add('off'); // (the card says it)
      return;
    }
    $('scanFrame').classList.add('got');
    if (navigator.vibrate) navigator.vibrate(30);
    scan.other = hit; // (no more frames)
    setTimeout(() => {
      closeScanner();
      joinRoom(hit.code);
    }, 250);
  }
  $('scanOpen').onclick = () => {
    const hit = scan.other;
    if (!hit) return;
    closeScanner();
    location.href = `${hit.origin}/phone?room=${hit.code}`; // (both checked in parseScan)
  };
  $('scanMore').onclick = () => {
    const hit = scan.other;
    if (hit) scan.passed = { key: hit.origin + hit.code, until: performance.now() + 3000 };
    scan.other = null;
    $('scanOther').classList.remove('on');
    $('scanStatus').classList.remove('off');
    scanSay(SCAN_HINT);
    nextScan();
  };
  $('scanJoin').onclick = () => {
    const c = $('scanCode').value.trim().toUpperCase();
    if (!isCode(c)) return scanSay('A code is 4 letters and numbers, as on the big screen.', 2500);
    closeScanner();
    joinRoom(c);
  };
  $('scanCancel').onclick = closeScanner;
  $('scanBtn').onclick = $('joinBtn').onclick = $('goneScan').onclick = () => openScanner();

  // Another game, joined in place: the motion sensors, height, hand and arm carry over.
  function joinRoom(next) {
    $('gone').classList.remove('on');
    if (next === code && joined) return setNet(true, 'Connected'); // (this one)
    leaveGame();
    rtcStop();
    code = next;
    showCode();
    $('codeInput').value = next;
    try {
      history.replaceState(null, '', `${location.pathname}?room=${next}`);
    } catch {}
    if (!started) {
      // the motion sensors start from a tap (an iPhone asks first): Connect paddle
      go('start');
      $('startErr').classList.remove('on');
      setNet(false, `Game ${next}: tap Connect paddle`);
      return;
    }
    newScreen = true;
    setNet(false, 'Joining…');
    connect();
  }
  // joined: that screen needs its own Center (which way it is from you); the rest it gets from here
  function newScreenSetup() {
    newScreen = false;
    send({ t: 'setup', heightCm, hand });
    if (!setupDone) return resetSetup();
    quick = true;
    $('centerNote').textContent = 'New screen. Point at it and tap Center: the rest of your setup carries over.';
    $('centerNote').style.display = 'block';
    go('center');
  }
  // after Center: the monitor keeps the reach itself, and the arm this phone measured goes as a sweep
  // (none measured: the monitor goes by your height). It answers calib-done: the ready screen, then Play.
  function quickSetup() {
    quick = false;
    carried = true;
    $('centerNote').style.display = 'none';
    const r = Number(localStorage.getItem('pb-arm-r'));
    send({ t: 'sweep', on: true });
    if (r > 0.3 && r < 1.1) send({ t: 'arm', r, n: 99 });
    send({ t: 'sweep', on: false });
  }
})();

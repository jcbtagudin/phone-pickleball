// Phone Pickleball server
// - HTTP  (port 3000): the monitor/display opens http://localhost:3000
// - HTTPS (port 3443): phones connect here (motion sensors need a secure page)
// - WebSocket on both: pairs one display with one phone per room and relays messages.
// - Online matches: two displays (each with its own phone) can play each other; see "online matches".
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import selfsigned from 'selfsigned';
import QRCode from 'qrcode';
import { FROM_DISPLAY, FROM_PHONE, cleanName, randomCode } from './worker/protocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTTP_PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);
const PUBLIC_DIR = path.join(__dirname, 'public');
const THREE_DIR = path.join(__dirname, 'node_modules', 'three', 'build');
const CERT_DIR = path.join(__dirname, 'cert');

// ---------- LAN address ----------
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) out.push({ name, address: a.address });
    }
  }
  // Prefer typical home/office ranges, and skip virtual adapters where possible.
  const score = (a) => {
    let s = 0;
    if (/^192\.168\./.test(a.address)) s += 3;
    else if (/^10\./.test(a.address)) s += 2;
    else if (/^172\.(1[6-9]|2\d|3[01])\./.test(a.address)) s += 1;
    if (/vEthernet|VirtualBox|VMware|WSL|Hyper-V|docker|Loopback/i.test(a.name)) s -= 5;
    return s;
  };
  return out.sort((a, b) => score(b) - score(a));
}
const LAN = lanAddresses();
const LAN_IP = process.env.LAN_IP || LAN[0]?.address || 'localhost';

// ---------- self-signed certificate (cached so the phone only accepts it once) ----------
async function getCert() {
  const keyFile = path.join(CERT_DIR, 'key.pem');
  const certFile = path.join(CERT_DIR, 'cert.pem');
  const ipFile = path.join(CERT_DIR, 'ips.txt');
  const ips = ['127.0.0.1', ...LAN.map((a) => a.address)];
  if (fs.existsSync(keyFile) && fs.existsSync(certFile) && fs.existsSync(ipFile)) {
    const known = fs.readFileSync(ipFile, 'utf8').split(',');
    if (ips.every((ip) => known.includes(ip))) {
      return { key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) };
    }
  }
  const notAfter = new Date();
  notAfter.setFullYear(notAfter.getFullYear() + 2);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'phone-pickleball.local' }], {
    keySize: 2048,
    algorithm: 'sha256',
    notAfterDate: notAfter,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      {
        name: 'subjectAltName',
        altNames: [{ type: 2, value: 'localhost' }, ...ips.map((ip) => ({ type: 7, ip }))],
      },
    ],
  });
  fs.mkdirSync(CERT_DIR, { recursive: true });
  fs.writeFileSync(keyFile, pems.private);
  fs.writeFileSync(certFile, pems.cert);
  fs.writeFileSync(ipFile, ips.join(','));
  return { key: pems.private, cert: pems.cert };
}

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  let pathname = '';
  try {
    pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {}
  if (!pathname || pathname.includes('\0')) {
    res.writeHead(400).end('Bad request'); // a broken address, such as /%
    return;
  }
  let root = PUBLIC_DIR;
  if (pathname.startsWith('/vendor/')) {
    root = THREE_DIR;
    pathname = pathname.slice('/vendor'.length);
  } else if (pathname === '/' || pathname === '/play') {
    pathname = '/index.html'; // the game (on the website / is the home page, and the game is at /play)
  } else if (pathname === '/phone') {
    pathname = '/phone.html';
  } else if (pathname === '/home') {
    pathname = '/home.html'; // the website's home page, to look at locally
  }
  const file = path.normalize(path.join(root, pathname));
  if (!file.startsWith(root + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  });
}

// ---------- rooms ----------
// room code -> { display: ws, phone: ws, mp: { name, id } | null, peer: room | null }
const rooms = new Map();
function newCode() {
  let code;
  do code = randomCode(4);
  while (rooms.has(code));
  return code;
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
}

// ---------- online matches ----------
// A display hosts an open match, which every display on this server sees in its list, and another
// display joins it by its id. Once two are paired the server passes their {t:'peer'} messages back
// and forth; the game itself runs on the two displays.
const openMatches = new Map(); // match id -> hosting room

function newMatchId() {
  let id;
  do id = randomCode(5);
  while (openMatches.has(id));
  return id;
}
const matchList = () => [...openMatches].map(([id, room]) => ({ id, name: room.mp.name }));
function broadcastList() {
  const msg = JSON.stringify({ t: 'mp-list', list: matchList() });
  for (const room of rooms.values()) if (!room.peer) send(room.display, msg);
}

// stop hosting, or end the match (the other display is told)
function leaveMatch(room) {
  if (room.mp?.id && openMatches.get(room.mp.id) === room) openMatches.delete(room.mp.id);
  const peer = room.peer;
  room.peer = null;
  room.mp = null;
  if (peer) {
    peer.peer = null;
    peer.mp = null;
    send(peer.display, { t: 'mp-left' });
  }
  broadcastList();
}

function handleMatch(ws, room, msg, text) {
  switch (msg.t) {
    case 'peer': {
      if (!room.peer) return;
      // the game sends ~35 a second; drop a flood rather than pass it on
      const now = Date.now();
      if (now - (ws.peerWindow || 0) > 1000) {
        ws.peerWindow = now;
        ws.peerCount = 0;
      }
      if (++ws.peerCount > 150) return;
      send(room.peer.display, text);
      break;
    }
    case 'mp-list':
      send(ws, { t: 'mp-list', list: matchList() });
      break;
    case 'mp-host':
      if (room.mp || room.peer) leaveMatch(room);
      room.mp = { name: cleanName(msg.name), id: newMatchId() };
      openMatches.set(room.mp.id, room);
      send(ws, { t: 'mp-hosting', id: room.mp.id });
      broadcastList();
      console.log(`[room ${ws.room}] hosting online match ${room.mp.id}`);
      break;
    case 'mp-name':
      if (room.mp) {
        room.mp.name = cleanName(msg.name);
        if (room.mp.id) broadcastList();
      }
      break;
    case 'mp-join': {
      const id = String(msg.id || '').trim().toUpperCase();
      const host = openMatches.get(id);
      if (!host || host === room) {
        send(ws, { t: 'mp-error', message: host ? "That's your own match." : `No open match with code ${id || '?'}.` });
        return;
      }
      if (room.mp || room.peer) leaveMatch(room);
      openMatches.delete(id);
      room.mp = { name: cleanName(msg.name), id: null };
      room.peer = host;
      host.peer = room;
      send(host.display, { t: 'mp-paired', role: 'host', name: room.mp.name });
      send(ws, { t: 'mp-paired', role: 'guest', name: host.mp.name });
      broadcastList();
      console.log(`[match ${id}] ${host.mp.name} vs ${room.mp.name}`);
      break;
    }
    case 'mp-leave':
      if (room.mp || room.peer) leaveMatch(room);
      break;
  }
}

async function handleConnection(ws) {
  ws.role = null;
  ws.room = null;
  ws.isAlive = true;
  ws.on('pong', () => (ws.isAlive = true));
  // one odd message, or one too long, never stops the server for everyone else
  ws.on('error', () => {});
  ws.on('message', (raw) => onMessage(raw).catch(() => {}));

  async function onMessage(raw) {
    const text = raw.toString();
    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }

    // A display talking about online matches, or to the display it plays against
    if (ws.role === 'display' && typeof msg.t === 'string' && (msg.t === 'peer' || msg.t.startsWith('mp-'))) {
      const room = rooms.get(ws.room);
      if (room) handleMatch(ws, room, msg, text);
      return;
    }

    // Fast path: once paired, relay to the other side untouched (only what each side may say)
    if (ws.role && msg.t !== 'host' && msg.t !== 'join') {
      const room = rooms.get(ws.room);
      if (!room) return;
      if (ws.role === 'phone' ? FROM_PHONE.has(msg.t) : FROM_DISPLAY.has(msg.t)) send(ws.role === 'phone' ? room.display : room.phone, text);
      return;
    }

    if (msg.t === 'host') {
      const code = newCode();
      rooms.set(code, { display: ws, phone: null, mp: null, peer: null });
      ws.role = 'display';
      ws.room = code;
      // Opened through a public https address (a tunnel or a web host)? Then the phone uses that
      // address too, which works from any network. Otherwise the phone needs this computer's Wi-Fi.
      const origin = typeof msg.origin === 'string' ? msg.origin : '';
      const viaPublic = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) && !/^https:\/\/(localhost|127\.0\.0\.1)(:|$)/i.test(origin);
      const phoneUrl = viaPublic ? `${origin}/phone?room=${code}` : `https://${LAN_IP}:${HTTPS_PORT}/phone?room=${code}`;
      const shareUrl = viaPublic ? origin : `http://${LAN_IP}:${HTTP_PORT}`; // where other desktops open the game
      const qrSvg = await QRCode.toString(phoneUrl, { type: 'svg', margin: 1, color: { dark: '#0b1d2a', light: '#ffffff' } });
      send(ws, { t: 'room', code, phoneUrl, shareUrl, qrSvg });
      send(ws, { t: 'mp-list', list: matchList() });
      console.log(`[room ${code}] display connected`);
    } else if (msg.t === 'join') {
      const code = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
      const room = rooms.get(code);
      if (!room) {
        send(ws, { t: 'error', message: `No game found with code ${code}. Check the code on the monitor.` });
        // the server may be reachable from the internet: don't let one connection guess codes
        ws.badJoins = (ws.badJoins || 0) + 1;
        if (ws.badJoins > 5) ws.close();
        return;
      }
      if (room.phone && room.phone !== ws) {
        send(room.phone, { t: 'kicked', message: 'Another phone took over this paddle.' });
        room.phone.close();
      }
      room.phone = ws;
      ws.role = 'phone';
      ws.room = code;
      send(ws, { t: 'joined', code });
      send(room.display, { t: 'phone-connected' });
      console.log(`[room ${code}] phone connected`);
    }
  }

  ws.on('close', () => {
    const room = rooms.get(ws.room);
    if (!room) return;
    if (ws.role === 'display' && room.display === ws) {
      send(room.phone, { t: 'display-gone' });
      rooms.delete(ws.room);
      if (room.mp || room.peer) leaveMatch(room);
      console.log(`[room ${ws.room}] display left, room closed`);
    } else if (ws.role === 'phone' && room.phone === ws) {
      room.phone = null;
      send(room.display, { t: 'phone-disconnected' });
      console.log(`[room ${ws.room}] phone left`);
    }
  });
}

// ---------- start ----------
const httpServer = http.createServer(serveStatic);
const httpsServer = https.createServer(await getCert(), serveStatic);

for (const server of [httpServer, httpsServer]) {
  const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: false, maxPayload: 64 * 1024 });
  wss.on('connection', handleConnection);
  setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 10000).unref();
}

httpServer.listen(HTTP_PORT, () => {
  httpsServer.listen(HTTPS_PORT, () => {
    console.log('\n  Phone Pickleball is running\n');
    console.log(`  Monitor:  http://localhost:${HTTP_PORT}`);
    console.log(`  Phones:   https://${LAN_IP}:${HTTPS_PORT}/phone   (scan the QR code on the monitor)`);
    console.log(`  Other desktops (online matches): http://${LAN_IP}:${HTTP_PORT}`);
    if (LAN.length > 1) {
      console.log(`\n  Other network addresses: ${LAN.slice(1).map((a) => `${a.address} (${a.name})`).join(', ')}`);
      console.log('  If the phone cannot connect, restart with the right one:  $env:LAN_IP="x.x.x.x"; npm start');
    }
    console.log('\n  The phone and this computer must be on the same Wi-Fi.\n');
  });
});

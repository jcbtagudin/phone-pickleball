// One game room: a monitor (the display), its phone paddle, and while it hosts an online match, the
// other desktop (the peer), which connects here with a key from the lobby. Messages between the monitor
// and its phone are passed on untouched (only the kinds each may send). Once the phone and monitor open
// their direct link (WebRTC), the paddle's stream no longer comes through here at all.
//
// The room may sleep (hibernate) between messages while its connections stay open, which forgets
// everything held in memory, so its small state lives in storage: { code, origin, mp }, where mp is
// null, { role: 'hosting', id, name }, { role: 'pending', id, name, key, peerName } (someone is joining)
// or { role: 'host', name, peerName } (playing them).
import { DurableObject } from 'cloudflare:workers';
import { FROM_DISPLAY, FROM_PHONE, cleanName } from './protocol.js';
import { qrSvg } from './qr.js';

const OPEN = 1; // WebSocket.OPEN
const PEER_WAIT = 20000; // ms for the joining desktop to connect, else the match is listed again
const PEER_RATE = 150; // online-match messages a second, each way (the game sends ~35): more is a flood

function send(ws, msg) {
  if (!ws || ws.readyState !== OPEN) return;
  try {
    ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
  } catch {}
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.st = undefined; // the state, once read from storage
    this.tags = new WeakMap(); // socket -> 'display' | 'phone' | 'peer'
    this.joined = new WeakSet(); // phones that joined (also marked on the socket, which outlasts a sleep)
    this.disp = null;
    this.ph = null;
    this.rate = { out: { at: 0, n: 0 }, in: { at: 0, n: 0 } };
    // the pages' keepalive, answered without waking the room
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ka"}', '{"t":"ka"}'));
  }

  // ---------- state
  async state() {
    if (this.st === undefined) this.st = (await this.ctx.storage.get('st')) || null;
    return this.st;
  }
  async save(st) {
    if (st) await this.ctx.storage.put('st', st);
    else {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    }
    this.st = st;
  }
  async setMatch(mp) {
    const st = await this.state();
    if (st) await this.save({ ...st, mp });
  }
  lobby() {
    return this.env.LOBBY.getByName('lobby');
  }

  // ---------- connections
  open(tag) {
    return this.ctx.getWebSockets(tag).filter((ws) => ws.readyState === OPEN);
  }
  tagOf(ws) {
    let tag = this.tags.get(ws);
    if (!tag) {
      tag = this.ctx.getTags(ws)[0];
      this.tags.set(ws, tag);
    }
    return tag;
  }
  display() {
    if (this.disp?.readyState !== OPEN) this.disp = this.open('display')[0] || null;
    return this.disp;
  }
  isJoined(ws) {
    if (this.joined.has(ws)) return true;
    if (!ws.deserializeAttachment()?.joined) return false;
    this.joined.add(ws);
    return true;
  }
  phone() {
    if (this.ph?.readyState !== OPEN || !this.isJoined(this.ph)) this.ph = this.open('phone').find((ws) => this.isJoined(ws)) || null;
    return this.ph;
  }
  peer() {
    return this.open('peer')[0] || null;
  }
  flooding(dir) {
    const r = this.rate[dir];
    const now = Date.now();
    if (now - r.at > 1000) Object.assign(r, { at: now, n: 0 });
    return ++r.n > PEER_RATE;
  }

  // The Worker hands over each new connection: ?as=display|phone|peer&room=CODE&origin=…(&key=… for a peer)
  async fetch(request) {
    const url = new URL(request.url);
    const as = url.searchParams.get('as');
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (as === 'display') {
      if (this.display()) return new Response('Code in use', { status: 409 });
      await this.save({ code: url.searchParams.get('room'), origin: url.searchParams.get('origin') || '', mp: null });
    } else if (as === 'peer') {
      const mp = (await this.state())?.mp;
      if (mp?.role !== 'pending' || mp.key !== url.searchParams.get('key') || !this.display() || this.peer()) {
        return new Response('No such match', { status: 404 });
      }
    } else if (as !== 'phone') return new Response('Bad request', { status: 400 });

    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [as]);
    this.tags.set(server, as);
    if (as === 'peer') {
      // the other desktop is here: now the match is on, for both
      const mp = (await this.state()).mp;
      await this.ctx.storage.deleteAlarm();
      await this.setMatch({ role: 'host', name: mp.name, peerName: mp.peerName });
      send(this.display(), { t: 'mp-paired', role: 'host', name: mp.peerName });
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 16384) return;
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== 'string') return;
    const tag = this.tagOf(ws);
    if (tag === 'phone') return this.fromPhone(ws, msg, data);
    if (tag === 'display') return this.fromDisplay(ws, msg, data);
    if (tag === 'peer') return this.fromPeer(ws, msg, data);
  }

  async webSocketClose(ws) {
    await this.closed(ws);
  }
  async webSocketError(ws) {
    await this.closed(ws);
  }

  // ---------- the phone
  async fromPhone(ws, msg, data) {
    if (msg.t !== 'join') {
      if (FROM_PHONE.has(msg.t) && this.isJoined(ws)) send(this.display(), data);
      return;
    }
    const display = this.display();
    if (!display) {
      const code = String(msg.code || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase();
      send(ws, { t: 'error', message: `No game found with code ${code || '?'}. Check the code on the monitor.` });
      ws.close(1000, 'No game');
      return;
    }
    for (const other of this.open('phone')) {
      if (other !== ws && this.isJoined(other)) {
        send(other, { t: 'kicked', message: 'Another phone took over this paddle.' });
        other.close(1000, 'Replaced');
      }
    }
    ws.serializeAttachment({ joined: true });
    this.joined.add(ws);
    this.ph = ws;
    send(ws, { t: 'joined', code: (await this.state())?.code });
    send(display, { t: 'phone-connected' });
  }

  // ---------- the monitor
  async fromDisplay(ws, msg, data) {
    switch (msg.t) {
      case 'host':
        return this.hello(ws);
      case 'peer': // to the other desktop, while we host a match
        if ((await this.state())?.mp?.role === 'host' && !this.flooding('out')) send(this.peer(), data);
        return;
      case 'mp-list':
      case 'mp-host':
      case 'mp-name':
      case 'mp-join':
      case 'mp-leave':
        return this.matchMsg(ws, msg);
      default:
        if (FROM_DISPLAY.has(msg.t)) send(this.phone(), data);
    }
  }

  // the monitor's first word: its code, the phone link and QR code, and the open matches
  async hello(ws) {
    const st = await this.state();
    if (!st) return;
    const phoneUrl = `${st.origin}/phone?room=${st.code}`;
    send(ws, { t: 'room', code: st.code, phoneUrl, shareUrl: `${st.origin}/play`, qrSvg: qrSvg(phoneUrl) });
    let list = [];
    try {
      list = await this.lobby().watch(st.code);
    } catch {}
    send(ws, { t: 'mp-list', list });
  }

  async matchMsg(ws, msg) {
    const st = await this.state();
    if (!st) return;
    const lobby = this.lobby();
    try {
      switch (msg.t) {
        case 'mp-list':
          send(ws, { t: 'mp-list', list: await lobby.list() });
          break;
        case 'mp-host': {
          await this.leave();
          const name = cleanName(msg.name);
          const { id, list } = await lobby.host(st.code, name);
          await this.setMatch({ role: 'hosting', id, name });
          send(ws, { t: 'mp-hosting', id });
          send(ws, { t: 'mp-list', list });
          break;
        }
        case 'mp-name': {
          const mp = st.mp;
          if (mp?.role !== 'hosting' && mp?.role !== 'pending') break;
          const name = cleanName(msg.name);
          await this.setMatch({ ...mp, name });
          if (mp.role === 'hosting') await lobby.rename(st.code, name);
          break;
        }
        case 'mp-join': {
          const id = String(msg.id || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
          if (st.mp?.role === 'hosting' && st.mp.id === id) {
            send(ws, { t: 'mp-error', message: "That's your own match." });
            break;
          }
          await this.leave();
          const res = await lobby.join(id, st.code, cleanName(msg.name));
          if (res.error) send(ws, { t: 'mp-error', message: res.error });
          // the guest plays through the host's room: it connects there with the key
          else send(ws, { t: 'mp-paired', role: 'guest', name: res.name, via: { room: res.room, key: res.key } });
          break;
        }
        case 'mp-leave':
          await this.leave();
          break;
      }
    } catch (e) {
      console.error('match message failed', msg.t, String(e));
      send(ws, { t: 'mp-error', message: 'Online matches are not available right now. Try again in a moment.' });
    }
  }

  // stop hosting, or end the match we host (the other desktop is told)
  async leave() {
    const st = await this.state();
    const mp = st?.mp;
    if (!mp) return;
    await this.setMatch(null);
    if (mp.role === 'pending') await this.ctx.storage.deleteAlarm();
    if (mp.role === 'hosting') await this.lobby().unhost(st.code);
    const peer = this.peer();
    if (peer) {
      send(peer, { t: 'mp-left' });
      peer.close(1000, 'Match over');
    }
  }

  // ---------- the other desktop (online match, we host)
  async fromPeer(ws, msg, data) {
    if (msg.t === 'mp-leave') {
      ws.close(1000, 'Left');
      await this.peerGone();
      return;
    }
    if (msg.t === 'peer' && (await this.state())?.mp?.role === 'host' && !this.flooding('in')) send(this.display(), data);
  }
  async peerGone() {
    const st = await this.state();
    if (st?.mp?.role !== 'host') return;
    await this.setMatch(null);
    send(this.display(), { t: 'mp-left' });
  }

  async closed(ws) {
    const tag = this.tagOf(ws);
    if (tag === 'display') {
      const st = await this.state();
      if (!st || this.display()) return;
      // the monitor left: the room closes
      send(this.phone(), { t: 'display-gone' });
      try {
        await this.leave();
        await this.lobby().unwatch(st.code);
      } catch {}
      await this.save(null);
    } else if (tag === 'phone') {
      if (!this.phone()) send(this.display(), { t: 'phone-disconnected' });
    } else if (tag === 'peer') {
      await this.peerGone();
    }
  }

  // the joining desktop never connected: list the match again
  async alarm() {
    const st = await this.state();
    const mp = st?.mp;
    if (mp?.role !== 'pending' || !this.display()) return;
    try {
      const { id, list } = await this.lobby().host(st.code, mp.name, mp.id);
      await this.setMatch({ role: 'hosting', id, name: mp.name });
      send(this.display(), { t: 'mp-hosting', id });
      send(this.display(), { t: 'mp-list', list });
    } catch {
      await this.setMatch(null);
    }
  }

  // ---------- called by the lobby
  // the match list changed; false means there's no monitor here any more
  pushList(list) {
    const display = this.display();
    send(display, { t: 'mp-list', list });
    return !!display;
  }
  // someone is joining the match we host: they connect with this key next
  async expectPeer(key, peerName) {
    const st = await this.state();
    if (!this.display() || st?.mp?.role !== 'hosting') return false;
    await this.setMatch({ ...st.mp, role: 'pending', key, peerName: cleanName(peerName) });
    await this.ctx.storage.setAlarm(Date.now() + PEER_WAIT);
    return true;
  }
}

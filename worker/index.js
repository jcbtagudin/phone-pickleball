// Phone Pickleball on Cloudflare: the website and its game server.
// The website's files are served straight from dist/ (built from public/ by scripts/build-site.mjs);
// this script runs for /ws, the game's live connections. Each game room (a monitor and its phone) is a
// Durable Object named by its 4-character game code, so it is created close to the monitor that opened
// it. The online match list is a single Lobby object, which only hears about hosting and joining.
import { randomCode } from './protocol.js';

export { Room } from './room.js';
export { Lobby } from './lobby.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== '/ws') return env.ASSETS.fetch(request);
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });

    // hand the connection to a room, saying who is connecting and which address the site was opened on
    const toRoom = (code, as, extra = {}) => {
      const q = new URLSearchParams({ as, room: code, origin: url.origin, ...extra });
      return env.ROOM.getByName(code).fetch(new Request(`https://room.internal/?${q}`, request));
    };

    const room = (url.searchParams.get('room') || '').toUpperCase();
    if (!room) {
      // a monitor: it gets a new game code (another one in the rare case that one is taken)
      for (let i = 0; i < 5; i++) {
        const res = await toRoom(randomCode(4), 'display');
        if (res.status !== 409) return res;
      }
      return new Response('Busy, try again', { status: 503 });
    }
    if (!/^[A-Z0-9]{4}$/.test(room)) return new Response('Unknown game code', { status: 404 });

    // the other desktop in an online match this room hosts, with the key the lobby gave it
    const key = url.searchParams.get('peer');
    if (key != null) return /^[a-f0-9]{32}$/.test(key) ? toRoom(room, 'peer', { key }) : new Response('Bad key', { status: 400 });

    return toRoom(room, 'phone');
  },
};

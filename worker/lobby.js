// The online match list for the whole site: who is hosting, and pairing someone who joins with the host.
// It only hears about hosting, joining and leaving, never the games themselves. Rooms whose monitor
// shows the list are "watchers" and get the new list whenever it changes.
import { DurableObject } from 'cloudflare:workers';
import { cleanName, randomCode } from './protocol.js';

const MAX_AGE = 6 * 3600e3; // ms: an open match nobody joined in this long was forgotten

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec('CREATE TABLE IF NOT EXISTS matches (id TEXT PRIMARY KEY, room TEXT NOT NULL, name TEXT NOT NULL, at INTEGER NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS watchers (room TEXT PRIMARY KEY)');
  }

  list() {
    this.sql.exec('DELETE FROM matches WHERE at < ?', Date.now() - MAX_AGE);
    return this.sql.exec('SELECT id, name FROM matches ORDER BY at LIMIT 50').toArray();
  }
  taken(id) {
    return this.sql.exec('SELECT 1 FROM matches WHERE id = ?', id).toArray().length > 0;
  }

  watch(room) {
    this.sql.exec('INSERT OR IGNORE INTO watchers (room) VALUES (?)', room);
    return this.list();
  }
  unwatch(room) {
    this.sql.exec('DELETE FROM watchers WHERE room = ?', room);
  }

  // a room hosts a match (again, with the same code if it's still free); returns its code and the list
  async host(room, name, id = null) {
    this.sql.exec('DELETE FROM matches WHERE room = ?', room);
    if (!id || this.taken(id)) {
      do id = randomCode(5);
      while (this.taken(id));
    }
    this.sql.exec('INSERT INTO matches (id, room, name, at) VALUES (?, ?, ?, ?)', id, room, cleanName(name), Date.now());
    const list = this.list();
    await this.broadcast(list, room);
    return { id, list };
  }
  async rename(room, name) {
    if (this.sql.exec('UPDATE matches SET name = ? WHERE room = ?', cleanName(name), room).rowsWritten) await this.broadcast(this.list());
  }
  async unhost(room) {
    if (this.sql.exec('DELETE FROM matches WHERE room = ?', room).rowsWritten) await this.broadcast(this.list());
  }

  // a room joins match `id`: the host's room expects it, with a one-time key to connect there
  async join(id, room, name) {
    const m = this.sql.exec('SELECT room, name FROM matches WHERE id = ?', id).toArray()[0];
    if (!m) return { error: `No open match with code ${id || '?'}.` };
    if (m.room === room) return { error: "That's your own match." };
    this.sql.exec('DELETE FROM matches WHERE id = ?', id); // taken off the list before anyone else can join it
    const key = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    let ok = false;
    try {
      ok = await this.env.ROOM.getByName(m.room).expectPeer(key, name);
    } catch (e) {
      console.error('expectPeer failed', String(e));
    }
    await this.broadcast(this.list(), room);
    return ok ? { room: m.room, name: m.name, key } : { error: 'That match has just ended.' };
  }

  // the new list to every room showing it (a room without its monitor stops watching)
  async broadcast(list, except = null) {
    const rooms = this.sql.exec('SELECT room FROM watchers').toArray().map((r) => r.room).filter((r) => r !== except);
    await Promise.all(
      rooms.map(async (room) => {
        let ok = false;
        try {
          ok = await this.env.ROOM.getByName(room).pushList(list);
        } catch {}
        if (!ok) this.sql.exec('DELETE FROM watchers WHERE room = ?', room);
      })
    );
  }
}

// Shared by both game servers: server.js (on your own computer) and the Cloudflare Worker (the website).

// What a phone may say to its monitor, and a monitor to its phone, through the server. Anything else
// (such as 'room', 'joined' or 'error') only the server says, so a page can't pass it off as the server's.
export const FROM_PHONE = new Set(['o', 'setup', 'center', 'reach', 'sweep', 'arm', 'ready', 'restart', 'step', 'guide', 'zone', 'view', 'gfx', 'venue', 'mode', 'ping', 'rtc']);
export const FROM_DISPLAY = new Set(['hit', 'stance', 'guide-state', 'zone-state', 'view-state', 'gfx-state', 'venue-state', 'mode-state', 'score', 'pong', 'sweep-progress', 'calib-done', 'reach-progress', 'reach-done', 'rtc']);

// game codes (4 characters) and match codes (5): no 0/O or 1/I to mix up
export const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function randomCode(length) {
  // 32 characters divide 256 evenly, so every one is equally likely
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join('');
}

export const cleanName = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 20) || 'Player';

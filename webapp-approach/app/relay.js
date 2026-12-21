// Stateless relay + static server. Identical in spirit to the spike relay.
// Dev:  Vite serves the app on :5173, this serves only WS on :8080.
// LAN:  `npm run serve` builds, then this serves ./dist AND WS on one port.
// VPS:  Caddy serves the static files and proxies /ws here; see ../DEPLOY.md
//       for the environment variables (HOST, TRUST_PROXY, ALLOWED_ORIGIN, …).

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = process.env.PORT || 8080;
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), 'dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let path = decodeURIComponent(url.pathname);
    if (path === '/' || path === '') path = '/index.html';
    const safe = normalize(path).replace(/^(\.\.[/\\])+/, '');
    const file = join(ROOT, safe);
    if (!file.startsWith(ROOT)) return void res.writeHead(403).end('Forbidden');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    // SPA fallback: unknown path -> index.html (only matters in prod)
    try {
      const body = await readFile(join(ROOT, 'index.html'));
      res.writeHead(200, { 'Content-Type': MIME['.html'] });
      res.end(body);
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found (run `npm run build` first for prod serving)');
    }
  }
});

// ---- WebSocket relay -------------------------------------------------------
// Stateless: every message from a socket is forwarded to the other sockets in
// the same session. The limits below only matter once the relay is reachable
// from the internet; on a LAN they're never hit.

const LOBBY = '__lobby__'; // the room Maestros announce live sessions in (see src/lib/lobby.svelte.ts)
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/; // project uuids, session codes, the lobby
const MAX_MSG_BYTES = Number(process.env.MAX_MSG_BYTES) || 2 * 1024 * 1024; // a whole project sync is ~KBs
const MAX_PEERS = Number(process.env.MAX_PEERS) || 32; // devices in one session
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS) || 1000;
const PING_MS = 30_000; // keepalive under any proxy idle timeout; also reaps dead sockets
// Behind a reverse proxy (Caddy / Cloudflare), the socket's address is the proxy's,
// so take the visitor's IP from the forwarded headers. Only trust them when told to:
// a client talking to the relay directly could send any header it likes.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Optional: only accept sockets opened by pages from this origin (e.g. https://band.example.com).
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '';

/** The visitor's IP: the proxy's forwarded header when trusted, else the socket's. */
function clientIp(req) {
  if (TRUST_PROXY) {
    const cf = req.headers['cf-connecting-ip'];
    if (typeof cf === 'string' && cf) return cf.trim();
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff) return xff.split(',')[0].trim();
  }
  return req.socket.remoteAddress || '';
}

/** "Same network" key for the lobby: the IPv4 address (a band's Wi-Fi shares one
 *  public address through NAT), or the /64 prefix for IPv6 (devices on one LAN share
 *  it, though each has its own address). */
function networkKey(ip) {
  const v4 = ip.replace(/^::ffff:/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) return v4;
  return ip.split(':').slice(0, 4).join(':');
}

/** The relay room for a requested session. On the public internet the lobby is
 *  split per network, so a Home page only lists sessions announced from the same
 *  network as the viewer, not every band on the server. On a LAN (no proxy) each
 *  device has its own local address, so the lobby stays one room there. */
function roomFor(id, req) {
  if (id === LOBBY && TRUST_PROXY) return `${LOBBY}:${networkKey(clientIp(req))}`;
  return id;
}

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG_BYTES });
const sessions = new Map(); // room -> Set<socket>

wss.on('connection', (socket, req) => {
  socket.on('error', () => {});
  if (ALLOWED_ORIGIN && req.headers.origin !== ALLOWED_ORIGIN) return void socket.close(1008, 'origin not allowed');

  const url = new URL(req.url, `http://${req.headers.host}`);
  const id = url.searchParams.get('session') || 'default';
  if (!SESSION_RE.test(id)) return void socket.close(1008, 'bad session id');
  const room = roomFor(id, req);

  if (!sessions.has(room) && sessions.size >= MAX_SESSIONS) return void socket.close(1013, 'relay full');
  const peers = sessions.get(room) ?? new Set();
  if (peers.size >= MAX_PEERS) return void socket.close(1013, 'session full');
  sessions.set(room, peers);
  peers.add(socket);
  const tag = id === LOBBY ? LOBBY : id; // never log visitor IPs
  console.log(`[relay] + join ${tag} (peers=${peers.size})`);

  socket.isAlive = true;
  socket.on('pong', () => (socket.isAlive = true));

  socket.on('message', (data, isBinary) => {
    for (const peer of peers) {
      if (peer !== socket && peer.readyState === peer.OPEN) peer.send(data, { binary: isBinary });
    }
  });
  socket.on('close', () => {
    peers.delete(socket);
    if (peers.size === 0) sessions.delete(room);
    console.log(`[relay] - leave ${tag} (peers=${peers.size})`);
  });
});

// Keepalive: ping every socket; one that didn't answer the previous ping is dead.
const pinger = setInterval(() => {
  for (const socket of wss.clients) {
    if (!socket.isAlive) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}, PING_MS);
wss.on('close', () => clearInterval(pinger));

// HOST: leave unset on a LAN (listen on every interface so phones can reach it);
// set HOST=127.0.0.1 behind a reverse proxy so only the proxy can.
const HOST = process.env.HOST || undefined;
server.listen(PORT, HOST, () => {
  console.log(`\n  bandAssemble relay on http://${HOST ?? 'localhost'}:${PORT}  (WS at /ws)`);
  console.log(`  proxy mode: ${TRUST_PROXY ? 'on (lobby per network)' : 'off'}`);
  console.log(`  prod (npm run serve): open http://<this computer's LAN IP>:${PORT}/`);
  console.log(`  dev: run \`npm run dev\` too, then open http://localhost:5173/\n`);
});

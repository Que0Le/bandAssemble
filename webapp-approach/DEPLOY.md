# Deploying bandAssemble to band.sapientoria.com

bandAssemble runs on the existing mindSwipe VPS (`vps4c8gb`, Debian 13), reached
through the same **Cloudflare Tunnel**, with no open web ports. It adds one Caddy
site, one small systemd service and one tunnel route; mindSwipe is not touched.

```
Phone / laptop ─HTTPS/WSS─> Cloudflare ═tunnel═> cloudflared ─> Caddy 127.0.0.1:80 ─┬─> /srv/bandassemble/web  (static app)
                                                                                     └─> /ws → 127.0.0.1:8787    (relay, Node)
```

- **Static app:** the files from `app/dist/`, including the drum-tab helper.
- **Relay:** `app/relay.js`, a small Node process that forwards WebSocket messages
  between the devices of a session. It stores nothing. Audio and video never reach
  the server; only chart text and play/pause/seek messages do.
- **No auth, by design.** Anyone with a session's link can join it. The session ID is
  the project's random UUID, and the Home page only lists live sessions announced
  from the visitor's own network (see "Live-session list" at the end).

Files used here:

| File | Goes to |
| --- | --- |
| [`deploy/Caddyfile.band`](deploy/Caddyfile.band) | appended to `/etc/caddy/Caddyfile` |
| [`deploy/bandassemble-relay.service`](deploy/bandassemble-relay.service) | `/etc/systemd/system/` |
| [`deploy.sh`](deploy.sh) | runs on your laptop: `web`, `relay` or `all` |

**Run order: 1 checks → 2 server setup → 3 relay → 4 Caddy → 5 app → 6 Cloudflare →
7 verify.** Commands run on the VPS unless marked *laptop*.

---

## 1. Checks (VPS, read-only)

```bash
ss -ltn | grep ':8787\b'                 # must print nothing (port free)
systemctl is-active caddy cloudflared    # both "active"
node -v 2>/dev/null || echo "no node"    # step 2 installs it if missing
```

If 8787 is taken, pick another port and change it in **both**
`deploy/bandassemble-relay.service` and `deploy/Caddyfile.band`.

Check mindSwipe still loads (`https://app.sapientoria.com`) so that if anything
breaks later, you know the new steps caused it.

## 2. Server setup (admin, once)

```bash
# Node 18+ for the relay. Debian 13 ships Node 20; npm is not needed.
sudo apt update && sudo apt install -y nodejs

# static files: written by the unprivileged deploy user, read by Caddy
sudo mkdir -p /srv/bandassemble/web
sudo chown deploy:deploy /srv/bandassemble/web && sudo chmod 755 /srv/bandassemble/web

# relay code: owned by root, read-only to the service
sudo mkdir -p /srv/bandassemble/relay
```

*Laptop*, in `webapp-approach/`: copy the two config files up.

```bash
scp deploy/Caddyfile.band deploy/bandassemble-relay.service vps4c8gb:/tmp/
```

## 3. Relay

VPS: install the service (enable it, but don't start it yet: the code isn't there).

```bash
sudo mv /tmp/bandassemble-relay.service /etc/systemd/system/
sudo chown root:root /etc/systemd/system/bandassemble-relay.service
sudo systemctl daemon-reload
sudo systemctl enable bandassemble-relay
```

*Laptop*, in `webapp-approach/`: ship the code and start it.

```bash
./deploy.sh relay
```

It packs `relay.js` and the `ws` package, uploads them to `/srv/bandassemble/relay`,
and restarts the service. `sudo` on the VPS may ask for your password. It should end
with `active`.

VPS:

```bash
ss -ltn | grep ':8787\b'                 # must show 127.0.0.1:8787, nothing else
journalctl -u bandassemble-relay -n 5 --no-pager
```

The log line `proxy mode: on (lobby per network)` confirms `TRUST_PROXY` is set.
Logs show session joins and leaves, never visitor addresses.

## 4. Caddy

```bash
sudo cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.before-band
sudo tee -a /etc/caddy/Caddyfile </tmp/Caddyfile.band >/dev/null
rm /tmp/Caddyfile.band
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
```

If `validate` fails, put the backup back before reloading:
`sudo cp /etc/caddy/Caddyfile.before-band /etc/caddy/Caddyfile`. A broken Caddyfile
takes mindSwipe down too.

## 5. App

*Laptop*, in `webapp-approach/`:

```bash
./deploy.sh web
```

It builds the app and copies `dist/` to `/srv/bandassemble/web` as the `deploy` user.
If `scp` is refused, give `deploy` your SSH key (mindSwipe's TUNNEL_CF.md step 5
shows how).

VPS:

```bash
curl -sI -H 'Host: band.sapientoria.com' http://127.0.0.1/ | head -1      # 200
```

## 6. Cloudflare

You don't create a DNS record by hand: adding the tunnel route creates it.

1. **DNS → Records:** if a record named `band` already exists (`A`, `AAAA` or
   `CNAME`), delete it first. A leftover `A` record is what causes error 522.
2. **Zero Trust → Networks → Tunnels** → your existing tunnel (the one showing
   **Healthy**; don't create a second) → **Published application routes** → add:

   | Subdomain | Domain | Path | Service |
   | --- | --- | --- | --- |
   | `band` | sapientoria.com | *(empty)* | `HTTP` `127.0.0.1:80` |

   Leave the HTTP Host Header setting empty, so Caddy gets the real hostname.
3. **Network → WebSockets:** must be on (it is by default).

Everything else is already set zone-wide for mindSwipe and suits bandAssemble too:
Always Use HTTPS on, Bot Fight Mode off (its challenges can break the WebSocket
handshake), no "Cache Everything" rule. The rate-limiting rule only covers `api.`.

**Optional private gate:** Zero Trust → Access → self-hosted app for
`band.sapientoria.com`, allow-list by email with one-time PIN. It covers the page and
`/ws` (same host), but every bandmate has to type a code on their phone before a QR
join works.

## 7. Verify

*Laptop:*

```bash
curl -sI https://band.sapientoria.com/ | head -1                              # 200
curl -sI https://band.sapientoria.com/some/route | head -1                    # 200 (SPA fallback)
curl -sI https://band.sapientoria.com/drum-tab-helper/index.html | head -1    # 200
curl -sI https://app.sapientoria.com/ | head -1                               # 200 (mindSwipe unaffected)
```

WebSocket through Cloudflare, from `webapp-approach/app` (uses its `ws` package):

```bash
node -e "const W=require('ws');const w=new W('wss://band.sapientoria.com/ws?session=check',{headers:{origin:'https://band.sapientoria.com'}});w.on('open',()=>{console.log('open');w.close()});w.on('error',e=>console.log('error',e.message))"
```

It should print `open`.

Then the real test: open `https://band.sapientoria.com` on the laptop, create a
project with a song, sit as **Maestro**, and join from a phone with the **Invite** QR
code. The header pill should read `connected` on both; press play and the phone
should follow.

| Symptom | Look at |
| --- | --- |
| Cloudflare error 522 | an old `A`/`AAAA` record for `band`: delete it, re-add the tunnel route |
| Cloudflare error 1033 | tunnel down: `systemctl status cloudflared` |
| 502 on the page | Caddy down, or files missing in `/srv/bandassemble/web` |
| Page loads, header says "no sync" | relay down (`systemctl status bandassemble-relay`), the Caddy `/ws` block, or `ALLOWED_ORIGIN` not matching `https://band.sapientoria.com` exactly |
| Phone isn't in the live list | different network or IP version: join by QR or link (see below) |
| Devices show different build stamps | one has a stale page: hard-reload it |

## Updating

- **App:** `./deploy.sh web` (*laptop*). `scp` leaves old hashed files behind; they're
  harmless, clear the folder now and then.
- **Relay:** `./deploy.sh relay` (*laptop*). Connected devices reconnect on their own
  within a few seconds.
- **Undo everything:** remove the tunnel route; on the VPS
  `sudo systemctl disable --now bandassemble-relay`, restore
  `/etc/caddy/Caddyfile.before-band` and reload Caddy, delete `/srv/bandassemble`.

---

## Reference

### Why it runs differently on the VPS

| On a LAN (`npm run serve`) | On the VPS |
| --- | --- |
| The relay serves the files and the WebSocket on port 8080 | Caddy serves the files; the relay only handles `/ws` |
| Listens on every interface so phones can reach it | `HOST=127.0.0.1`: only Caddy can reach it |
| One live-session list for everyone on the relay | `TRUST_PROXY=1`: one list per visitor network |
| Plain http, so no secure context on phones | HTTPS, so clipboard, wake-lock etc. are available |

### Relay settings (environment variables, set in the service file)

| Variable | VPS value | Default | Meaning |
| --- | --- | --- | --- |
| `PORT` | `8787` | `8080` | Port the relay listens on |
| `HOST` | `127.0.0.1` | every interface | Address the relay listens on |
| `TRUST_PROXY` | `1` | off | Read the visitor IP from `CF-Connecting-IP` / `X-Forwarded-For`, and split the live-session list per network. Only set it behind a proxy. |
| `ALLOWED_ORIGIN` | `https://band.sapientoria.com` | none | Refuse WebSockets opened by pages from any other site |
| `MAX_MSG_BYTES` | | 2 MiB | Largest message; a project sync is a few KB |
| `MAX_PEERS` | | 32 | Devices per session |
| `MAX_SESSIONS` | | 1000 | Sessions on the relay at once |

The relay also pings every socket every 30 s. That keeps the connection active under
Cloudflare's idle timeout and closes sockets whose device is gone.

### Live-session list

Each Maestro announces its session in a shared lobby room, and the Home page lists
what it hears. With `TRUST_PROXY=1` the relay keys that room by the visitor's public
address: the IPv4 address, or the /64 prefix for IPv6. A band on one Wi-Fi shares
that address, so they see each other's sessions and nobody else's.

It can miss: a phone on mobile data, or one that reaches Cloudflare over IPv6 while
the laptop uses IPv4, won't see the session in the list. Those players join with the
**Invite** QR code or link instead, which always works.

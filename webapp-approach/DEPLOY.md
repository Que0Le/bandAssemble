# Deploying bandAssemble to a VPS behind Cloudflare

This puts bandAssemble on a public HTTPS address, on a VPS reached through a
**Cloudflare Tunnel** with no open web ports. It follows the same setup as the
mindSwipe VPS (Caddy on loopback, `cloudflared`, an unprivileged `deploy` user), so it
can share that machine.

Replace `band.example.com` with your hostname and `vps` with your SSH host
throughout.

```
Phone / laptop ─HTTPS/WSS─> Cloudflare ═tunnel═> cloudflared ─> Caddy 127.0.0.1:80 ─┬─> /srv/bandassemble/web  (static app)
                                                                                     └─> /ws → 127.0.0.1:8787    (relay, Node)
```

- **Static app:** the files from `app/dist/`, including the drum-tab helper.
- **Relay:** `app/relay.js`, a small Node process that forwards WebSocket messages
  between the devices of a session. It stores nothing. Audio and video never reach
  the server; only chart text and transport messages do.
- **No auth, by design.** Anyone with a session's link can join it. The session ID is
  the project's random UUID, and the Home page only lists live sessions announced
  from the visitor's own network (see "Live-session list" below).

## Why it runs differently on a VPS

| On a LAN (`npm run serve`) | On the VPS |
| --- | --- |
| The relay serves the files and the WebSocket on port 8080 | Caddy serves the files; the relay only handles `/ws` |
| Listens on every interface so phones can reach it | `HOST=127.0.0.1`: only Caddy can reach it |
| One live-session list for everyone on the relay | `TRUST_PROXY=1`: one list per visitor network |
| Plain http, so no secure context on phones | HTTPS, so clipboard, wake-lock etc. are available |

### Relay settings (environment variables)

| Variable | VPS value | Default | Meaning |
| --- | --- | --- | --- |
| `PORT` | `8787` | `8080` | Port the relay listens on |
| `HOST` | `127.0.0.1` | every interface | Address the relay listens on |
| `TRUST_PROXY` | `1` | off | Read the visitor IP from `CF-Connecting-IP` / `X-Forwarded-For`, and split the live-session list per network. Only set it behind a proxy. |
| `ALLOWED_ORIGIN` | `https://band.example.com` | none | Refuse WebSockets opened by pages from any other site |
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

---

## 1. Node on the VPS (admin, once)

The relay needs Node 18 or newer and the `ws` package. Debian's own package is
enough:

```bash
sudo apt update && sudo apt install -y nodejs npm
node -v          # 18 or newer
```

## 2. Folders (admin, once)

```bash
# static files: written by the unprivileged deploy user, read by Caddy
sudo mkdir -p /srv/bandassemble/web
sudo chown deploy:deploy /srv/bandassemble/web && sudo chmod 755 /srv/bandassemble/web

# relay code: owned by root, read-only to the service
sudo mkdir -p /srv/bandassemble/relay
```

## 3. Relay code (admin, after each relay change)

*Laptop*, in `webapp-approach/app`:

```bash
scp relay.js package.json package-lock.json vps:/tmp/
```

VPS:

```bash
sudo mv /tmp/relay.js /tmp/package.json /tmp/package-lock.json /srv/bandassemble/relay/
cd /srv/bandassemble/relay
sudo npm ci --omit=dev          # installs ws (and the app's other small runtime deps)
sudo chown -R root:root /srv/bandassemble/relay
```

## 4. Relay service (admin, once)

```bash
sudo tee /etc/systemd/system/bandassemble-relay.service >/dev/null <<'EOF'
[Unit]
Description=bandAssemble WebSocket relay
After=network.target

[Service]
WorkingDirectory=/srv/bandassemble/relay
ExecStart=/usr/bin/node relay.js
Environment=PORT=8787
Environment=HOST=127.0.0.1
Environment=TRUST_PROXY=1
Environment=ALLOWED_ORIGIN=https://band.example.com
Restart=on-failure

# runs as a throwaway user with no access to the rest of the system
DynamicUser=yes
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
RestrictAddressFamilies=AF_INET AF_INET6

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now bandassemble-relay
systemctl status bandassemble-relay --no-pager
ss -ltn | grep 8787             # must show 127.0.0.1:8787
```

Logs: `journalctl -u bandassemble-relay -f`. They show session joins and leaves,
never visitor addresses.

## 5. Caddy (admin, once)

Add this site to `/etc/caddy/Caddyfile`, next to the existing ones:

```caddy
http://band.example.com {
	bind 127.0.0.1

	# WebSocket relay. Caddy passes the upgrade through and forwards
	# Cloudflare's CF-Connecting-IP header unchanged.
	handle /ws {
		reverse_proxy 127.0.0.1:8787
	}

	handle {
		root * /srv/bandassemble/web
		encode gzip zstd
		try_files {path} /index.html
		# hashed assets cache fine; never serve a stale app shell
		@shell path /index.html
		header @shell Cache-Control "no-cache"
		file_server
	}
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo systemctl reload caddy
curl -sI -H 'Host: band.example.com' http://127.0.0.1/ | head -1     # 200 once step 6 is done
```

## 6. Build and upload the app (you, after each app change)

*Laptop*, in `webapp-approach/app`:

```bash
npm ci
npm run build
scp -r dist/. deploy@vps:/srv/bandassemble/web/
```

`scp` leaves old hashed files behind. They're harmless; clear the folder now and then.

## 7. Cloudflare (once)

1. **Tunnel route:** Zero Trust → Networks → Tunnels → your tunnel → **Published
   application routes** → add subdomain `band`, your domain, no path, service
   `HTTP` `127.0.0.1:80`. Leave the HTTP Host Header empty, so Caddy picks the
   site by name. Cloudflare creates the DNS record.
2. **WebSockets:** Network → **WebSockets** must be on (it is by default).
3. **SSL/TLS → Edge Certificates:** Always Use HTTPS on.
4. Keep **Bot Fight Mode** off: its challenges can break the WebSocket handshake.
5. Don't add a "Cache Everything" rule for `band.`.
6. **Optional private gate:** Zero Trust → Access → self-hosted app for
   `band.example.com`, allow-list by email with one-time PIN. It covers the page and
   `/ws` (same host), but every bandmate has to type a code on their phone before a
   QR join works.

## 8. Verify

*Laptop:*

```bash
curl -sI https://band.example.com/ | head -1                              # 200
curl -sI https://band.example.com/some/route | head -1                    # 200 (SPA fallback)
curl -sI https://band.example.com/drum-tab-helper/index.html | head -1    # 200
```

WebSocket through Cloudflare, from `webapp-approach/app` (uses its `ws` package):

```bash
node -e "const W=require('ws');const w=new W('wss://band.example.com/ws?session=check',{headers:{origin:'https://band.example.com'}});w.on('open',()=>{console.log('open');w.close()});w.on('error',e=>console.log('error',e.message))"
```

It should print `open`. With a different `origin` the relay closes the socket.

Then the real test: open the site on a laptop, create a project, sit as **Maestro**,
and join from a phone with the **Invite** QR code. The header pill should read
`connected` on both, and the phone's details panel should show a clock offset and a
best RTT.

| Symptom | Look at |
| --- | --- |
| Cloudflare error 1033 | tunnel down: `systemctl status cloudflared` |
| 502 on the page | Caddy down, or the files missing in `/srv/bandassemble/web` |
| Page loads, header says "no sync" | relay down (`systemctl status bandassemble-relay`), the Caddy `/ws` block, or `ALLOWED_ORIGIN` not matching the address in the browser exactly |
| Phone isn't in the live list | different network or IP version: join by QR or link (see "Live-session list") |
| Devices show different build stamps | one has a stale page: hard-reload it |

## Updating

- **App:** step 6.
- **Relay:** step 3, then `sudo systemctl restart bandassemble-relay`. Connected
  devices reconnect on their own within a few seconds.

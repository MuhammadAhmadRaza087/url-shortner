# URL Shortener: self-hosted on a free Oracle Cloud server

A tiny URL shortener (Node.js + Express + MongoDB) with click counts, built to show how to deploy a real app on a free Oracle Cloud server: clone from GitHub, run with PM2, put Caddy in front. It runs on the bare server IP first, then on your own domain (or a free sslip.io one) with free HTTPS.

```
go.yourdomain.com/yt  ->  302 redirect  ->  https://youtube.com/@yourchannel
```

## What you get

- Short links with random or custom slugs (`/yt`, `/github`, `/a8Kp2x`)
- A click counter on every link that updates live on the admin page
- An admin page protected by a token, so strangers can't create links on your domain
- MongoDB and the app reachable only from inside the server. Caddy is the only thing open to the internet.

## How it fits together

```
Internet ──► Oracle Security List (80, 443)
         ──► iptables on the VM (80, 443)
         ──► Caddy (HTTPS, auto certificate)
         ──► Node app on 127.0.0.1:3000 (kept alive by PM2)
         ──► MongoDB on 127.0.0.1:27017
```

## Project files

```
src/server.js          the whole backend: routes, model, redirect
public/index.html      admin page (create, copy, delete links, see clicks)
ecosystem.config.js    PM2 config
Caddyfile              reverse proxy + HTTPS config
.env.example           settings you copy to .env
```

API (all `/api` routes need `Authorization: Bearer <ADMIN_TOKEN>`):

| Method | Path | What it does |
|---|---|---|
| `POST` | `/api/links` | create `{ "url": "...", "slug": "optional" }` |
| `GET` | `/api/links` | list links with click counts |
| `DELETE` | `/api/links/:slug` | delete a link |
| `GET` | `/:slug` | redirect + count the click |
| `GET` | `/healthz` | health check |

---

## Deploy on Oracle Cloud (Ubuntu 24.04, Ampere A1 or AMD)

You need: an Oracle Cloud VM with a public IP and SSH access. A domain is optional: the app works on the bare IP first, and step 7 adds HTTPS with your own domain or a free sslip.io name.

### 1. SSH into the server

```bash
ssh -i ~/.ssh/oracle_key ubuntu@YOUR_SERVER_IP
sudo apt update && sudo apt upgrade -y
```

### 2. Install Node.js 22 and PM2

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git
sudo npm install -g pm2
node -v
```

### 3. Install MongoDB 8

```bash
sudo apt install -y gnupg curl
curl -fsSL https://www.mongodb.org/static/pgp/server-8.0.asc | \
  sudo gpg -o /usr/share/keyrings/mongodb-server-8.0.gpg --dearmor
echo "deb [ arch=amd64,arm64 signed-by=/usr/share/keyrings/mongodb-server-8.0.gpg ] https://repo.mongodb.org/apt/ubuntu noble/mongodb-org/8.0 multiverse" | \
  sudo tee /etc/apt/sources.list.d/mongodb-org-8.0.list
sudo apt update && sudo apt install -y mongodb-org
sudo systemctl enable --now mongod
sudo systemctl status mongod --no-pager
```

By default MongoDB listens only on `127.0.0.1`, so nobody on the internet can reach it. Keep it that way: do **not** open port 27017 anywhere.

### 4. Clone and start the app

```bash
git clone https://github.com/YOUR_USERNAME/url-shortener.git
cd url-shortener
npm ci --omit=dev

cp .env.example .env
openssl rand -hex 24        # copy this output
nano .env                   # paste it as ADMIN_TOKEN, set BASE_URL=http://YOUR_SERVER_IP

pm2 start ecosystem.config.js
pm2 save
pm2 startup                 # run the command it prints, so the app starts after a reboot

curl http://127.0.0.1:3000/healthz    # should print {"ok":true}
```

### 5. Open ports 80 and 443 (most people get stuck here)

Oracle blocks traffic in **two** places. You have to open both.

**a) Security List (Oracle Cloud console)**

Networking → Virtual Cloud Networks → your VCN → Security Lists → Default Security List → Add Ingress Rules:

| Source CIDR | IP Protocol | Destination Port |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

**b) iptables on the VM**

Oracle's Ubuntu image ships with iptables rules that reject everything except SSH, even after you fix the Security List:

```bash
sudo iptables -I INPUT -p tcp -m multiport --dports 80,443 -m conntrack --ctstate NEW -j ACCEPT
sudo netfilter-persistent save      # keep the rule after reboot
```

Don't run `ufw enable` or flush iptables (`iptables -F`) on Oracle images. Either one can lock you out of SSH.

### 6. Install Caddy and open the app on your server IP (no domain needed)

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |   sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' |   sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt update && sudo apt install -y caddy

cd ~/url-shortener
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

The Caddyfile starts with a `:80` block, so Caddy serves the app on plain HTTP. Open `http://YOUR_SERVER_IP`, unlock with your `ADMIN_TOKEN`, create `/yt`, and open `http://YOUR_SERVER_IP/yt`. The app is live.

Plain HTTP sends your admin token unencrypted. That's fine for a quick test, but move to HTTPS (step 7) before you use it for real.

### 7. Add a domain and free HTTPS

Pick one:

**a) Your own domain.** At your DNS provider, add an **A record**:

| Type | Name | Value |
|---|---|---|
| A | `go` | `YOUR_SERVER_IP` |

If you use Cloudflare, set it to **DNS only** (grey cloud), so Caddy can get its certificate. Check it with `nslookup go.yourdomain.com`.

**b) No domain? Use sslip.io (free).** `1-2-3-4.sslip.io` automatically points to IP `1.2.3.4`. Write your IP with dashes instead of dots, for example `152-67-10-20.sslip.io`. There's nothing to sign up for.

Then edit the Caddyfile: delete the `:80 { ... }` block, uncomment the domain block and put your domain (or sslip.io name) in it:

```bash
nano Caddyfile
sudo cp Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo journalctl -u caddy -n 30 --no-pager    # look for "certificate obtained successfully"

nano .env                    # BASE_URL=https://go.yourdomain.com
pm2 restart url-shortener
```

Open `https://go.yourdomain.com` (or `https://152-67-10-20.sslip.io`). You get the padlock, `http://` redirects to `https://` automatically, and Caddy renews the certificate by itself.

---

## Updating after you push new code

```bash
cd ~/url-shortener
git pull
npm ci --omit=dev
pm2 restart url-shortener
```

## Run locally

Needs Node 22+ and a MongoDB running on `localhost:27017`.

```bash
npm install
cp .env.example .env     # set ADMIN_TOKEN
npm run dev              # http://localhost:3000
```

## Troubleshooting

| Problem | Check |
|---|---|
| Browser times out | Security List rule **and** iptables rule (step 5). Run `sudo iptables -L INPUT -n --line-numbers` and make sure the 80/443 ACCEPT line comes before the REJECT line. |
| Caddy can't get a certificate | DNS must point to the server (`nslookup` it), ports 80 and 443 must be open, Cloudflare proxy off. |
| `502 Bad Gateway` | The app isn't running: `pm2 status`, `pm2 logs url-shortener`. |
| App exits at start | `ADMIN_TOKEN` missing or shorter than 12 characters in `.env`, or MongoDB is down (`sudo systemctl status mongod`). |
| Clicks not counting | Short links use `302` redirects on purpose. A `301` would get cached by the browser and later clicks would never reach the server. |

## Why 302 and not 301?

Browsers cache a `301 Moved Permanently` and stop asking the server, so clicks after the first one wouldn't be counted. A `302` makes every click go through your server.

## License

MIT

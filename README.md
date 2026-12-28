# Porta

[![CI](https://github.com/L1M80/porta/actions/workflows/ci.yml/badge.svg)](https://github.com/L1M80/porta/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Version](https://img.shields.io/badge/version-0.17.0-green)

Remote web interface for [Antigravity](https://antigravity.google/) Agent Manager.  
Access your local Antigravity sessions from your phone, tablet, or any remote browser through a lightweight LSP bridge.

Porta is a two-part system: a **proxy** that bridges your local Antigravity Language Server to the network, and a **web UI** (installable PWA) that gives you a mobile-friendly chat interface.

It can do the same for Codex and Claude Code, and bring several agents into [one shared thread](docs/threads.md).

<p align="center">
  <img src="docs/screenshot.png" alt="Porta — desktop and mobile" width="720">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="Porta mobile demo" width="360">
</p>

## Quick start

**Prerequisites**: **[Node.js](https://nodejs.org/) ≥ 22**, **[pnpm](https://pnpm.io/) ≥ 10**, and a running
[Antigravity](https://antigravity.google/) instance.

> **Warning:** Porta is a bridge to Antigravity. If Antigravity is not
> running, the proxy will start but cannot connect to any session.

> **Note:** Codex and Claude Code also work without Antigravity. They are off until
> you name them in `.env`, for example `PORTA_AGENTS=antigravity,codex,claude-code`.
> Porta starts their commands by itself, so it is enough that they are installed and
> signed in.

```bash
git clone https://github.com/L1M80/porta.git
cd porta
pnpm install
cp .env.example .env   # edit if needed — see comments inside
pnpm dev               # proxy (:3170) + web (:3070)
```

Open `http://localhost:3070` in your browser.

### LAN access

To access from another device on your home network:

```bash
# Set PORTA_HOST to this machine's LAN IP in .env
PORTA_HOST=192.168.1.23
```

Devices on the same network can reach the proxy at `http://192.168.1.23:3170`.  
Wildcard binds (`0.0.0.0`, `::`) are rejected by default and require `PORTA_ALLOW_WILDCARD=1`. Public IPs are rejected at startup for safety.

> **Note:** to also access the Vite dev UI from LAN, start it with `--host`:
>
> ```bash
> pnpm --filter @porta/web dev -- --host
> ```

Every one of these devices can then use your agents. To let in only your own, set
an access token in `.env`:

```bash
PORTA_REQUIRE_AUTH=1
PORTA_ACCESS_TOKEN=<a long random string>
```

Then open the web UI once on each device with `?access_token=<token>` at the end
of its address. Use the IP address, or a name like `desktop.local` that you have
added to `PORTA_ALLOWED_HOSTS` in `.env`. With other names, browsers keep the token
only over HTTPS.

## Why Porta?

There are several ways to access a local development environment
remotely. Here's how Porta compares:

| Approach                              | Data sent           | Bandwidth      | Latency                   | Mobile UX                    | Self-hosted |
| ------------------------------------- | ------------------- | -------------- | ------------------------- | ---------------------------- | ----------- |
| **Screen sharing** (VNC, RDP, Parsec) | Pixel stream        | High           | Noticeable                | Poor: tiny text, no touch UX | ✅          |
| **SSH + port forwarding**             | Raw TCP             | Low            | Low                       | No UI: terminal only         | ✅          |
| **Cloud IDE** (Codespaces, Gitpod)    | Full workspace      | N/A (cloud)    | Varies                    | Usable but heavy             | ❌          |
| **Porta**                             | Structured LSP data | **Negligible** | **Real-time** (WebSocket) | **Native PWA**               | ✅          |

Porta doesn't stream pixels or run your workspace in the cloud. It
relays structured conversation data through the Antigravity Language
Server Protocol, so you get:

- **Near-zero bandwidth**: JSON messages, not video frames
- **Real-time streaming**: WebSocket push, no polling lag
- **Native mobile experience**: [installable PWA](docs/pwa.md) with touch-optimized UI
- **Full privacy**: your code and conversations never leave your machine. The only
  exceptions are [notifications](docs/pwa.md#notifications) on a phone, which are
  encrypted, and off until you switch them on
- **No vendor lock-in**: self-hosted, MIT-licensed, works with any Antigravity installation

## Shared threads

One topic can stay in one thread, even when the participants change. Discuss a
design with Codex, invite Claude Code to challenge it, choose which earlier
messages it gets to read, and let the two answer each other within a limit that
you set. You see the same thread on all your devices, also after a restart.

[Shared threads](docs/threads.md) explains how this works, what the agents are
allowed to do, and how to use the agents on your other machines.

## Limitations

Porta is a **chat interface**, not a full remote IDE. These
constraints are inherent to its LSP-bridge architecture:

- **Antigravity must be running**: Porta is a bridge, not a
  standalone tool. No Antigravity instance → no data. Codex and Claude Code
  only have to be installed.
- **Bounded by Antigravity**: Porta can only expose what the
  Antigravity Language Server provides. If Antigravity doesn't support
  a feature, Porta can't offer it either. The same goes for the other
  agents.
- **No code editing or terminal**: Porta relays conversation-level
  data only. Use your local editor or SSH for file operations.
- **Single user**: The proxy connects to one local Antigravity
  Language Server. There is no multi-user or multi-tenant model. Everyone
  who can open your Porta acts as you.

### Platform support

| Tier       | Platform    | Status                                               |
| ---------- | ----------- | ---------------------------------------------------- |
| **Tier 1** | Linux (x64) | Developed and tested on real hardware                |
| **Tier 2** | Windows     | Tested on real hardware; less extensively than Linux |
| **Tier 3** | macOS       | CI passes; no real-hardware testing by maintainers   |

> Porta's proxy must run on the **same side** as Antigravity. If
> Antigravity runs on your Windows host, run Porta from PowerShell / cmd,
> **not** from inside WSL2. Conversely, if Antigravity runs inside WSL2,
> run Porta from WSL2, **not** from Windows. The two environments cannot
> see each other's processes. For agents on both sides, run Porta on both and
> [connect them](docs/threads.md#agents-on-other-machines).

When running the proxy in a container that does not expose standard Docker,
Podman, Kubernetes, or containerd markers, set `PORTA_CONTAINER=1` so the proxy
skips host PID checks and relies on network probing.

## Remote access with Cloudflare

```mermaid
flowchart LR
  Browser

  subgraph CF ["Cloudflare (optional)"]
    Pages["Pages(static SPA)"]
    Tunnel
    ZT["Zero Trust"]
  end

  subgraph Local ["Your machine"]
    Proxy["Proxy(:3170)"]
    LS["Antigravity LS"]
    Agents["Codex, Claude Code"]
  end

  Browser -- HTTPS --> Pages --> ZT --> Tunnel --> Proxy --> LS
  Proxy --> Agents
  Browser -. local .-> Proxy
```

- **Local-only mode** (Quick start above): Browser → Proxy → LS. No cloud services needed.
- **Remote mode**: Cloudflare Pages + Tunnel + Zero Trust for secure remote access without exposing your network.

Cloudflare can be used in two different ways:

### Option A: Quick Tunnel (temporary testing)

If you only want to try Porta remotely and do not need a stable hostname, use a
Cloudflare Quick Tunnel.

- No custom domain required
- Best for demos and short-lived testing
- Not recommended for ongoing use: the hostname is temporary, and Cloudflare documents Quick Tunnels as testing-only infrastructure

To avoid stale copy-pasted instructions, follow Cloudflare's current docs:

- [Quick Tunnels](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/)
- [Cloudflare Tunnel setup](https://developers.cloudflare.com/tunnel/setup/)

Use a named tunnel instead if you want a stable API hostname, a fixed Cloudflare
Pages deployment, or long-lived remote access.

### Option B: Named tunnel + Pages (recommended for regular remote use)

This is the stable pattern for ongoing remote access. It requires:

- A **Cloudflare** account
- **Cloudflare Tunnel** (`cloudflared`) installed and authenticated
- A **Cloudflare Pages** project (for hosting the static SPA)
- A domain managed by **Cloudflare** for the tunnel hostname
- **Cloudflare Zero Trust** for authentication before exposing the API

### 1. Configure `.env`

Set the proxy runtime and Cloudflare-related variables in `.env`:

```bash
# .env
PORTA_CORS_ORIGINS=https://<YOUR_PAGES_DOMAIN>
PORTA_TUNNEL_NAME=<YOUR_TUNNEL_NAME>
PORTA_CF_PROJECT=<YOUR_PROJECT_NAME>
PORTA_CLOUDFLARED_CONFIG=/path/to/config.yml
```

### 2. Create the named tunnel

Point the tunnel at your local proxy:

```bash
cloudflared tunnel create <YOUR_TUNNEL_NAME>
cloudflared tunnel route dns <YOUR_TUNNEL_NAME> <YOUR_API_SUBDOMAIN>
```

Then add an ingress rule to your `cloudflared` config so the named tunnel sends
traffic to Porta's proxy:

```yaml
tunnel: <YOUR_TUNNEL_ID>
credentials-file: /path/to/<YOUR_TUNNEL_ID>.json

ingress:
  - hostname: <YOUR_API_SUBDOMAIN>
    service: http://127.0.0.1:3170
  - service: http_status:404
```

Save this file at the path assigned to `PORTA_CLOUDFLARED_CONFIG`. This makes
sure `pnpm dev:cloud` starts `cloudflared` with the same config you validate.

You can verify the config resolves to the proxy before starting the tunnel:

```bash
cloudflared tunnel --config /path/to/config.yml ingress rule https://<YOUR_API_SUBDOMAIN>/api/health
```

### 3. Create `.env.production`

Create `.env.production` in the repo root for the web build:

```bash
# .env.production
# Do not set VITE_API_BASE here. The frontend must use the Pages Edge proxy so
# Cloudflare Access service credentials are never exposed to the browser.
# Optional when hosting the web UI below a path such as https://example.com/porta/
PORTA_BASE_PATH=/porta
```

### 4. Build and deploy the SPA

```bash
pnpm deploy
```

This uses `PORTA_CF_PROJECT` from `.env`. If you prefer, you can run the
equivalent `wrangler pages deploy` command manually.

### 5. Secure your API with Cloudflare Access (Zero Trust)

Complete this step **before starting the tunnel**. Porta's proxy exposes
conversation, command approval, file, and raw RPC endpoints, and it asks for an
access token only if you set one. CORS is not an authentication boundary. With Codex
or Claude Code, whoever reaches the proxy can also start agents on your machine.

Protect **both** your frontend and your API using Cloudflare Access.

Porta's built-in Edge Proxy securely bridges the two by injecting Machine-to-Machine authentication tokens, completely hiding your backend from the internet.

To set this up, follow these precise steps:

**1. Create Two Separate Applications**
In your **Cloudflare Zero Trust** dashboard, under **Access > Applications**, you must create **two** distinct applications:
- **Frontend App**: Protects your Pages deployment (e.g., `https://<YOUR_PAGES_DOMAIN>`). Configure this with standard user login policies (e.g., email OTP).
- **Backend API App**: Protects your Tunnel (e.g., `https://<YOUR_API_SUBDOMAIN>`). 

**2. Generate Service Tokens**
1. Navigate to **Access > Service Auth**.
2. Create a new Service Token for Porta. This will generate a **Client ID** and **Client Secret**.

**3. Add the Service Auth Policy to the Backend API**
1. Open the **Backend API App** you created in Step 1.
2. Go to the **Policies** tab and add a new policy.
3. Set the action to **Service Auth**.
4. In the rules, configure it to **Include > Service Token** and select the token you just created.

**4. Configure Cloudflare Pages Environment Variables**
1. Go to your **Cloudflare Pages** dashboard for `<YOUR_PROJECT_NAME>`.
2. Under **Settings > Environment variables**, add the following **three** variables to **both Production and Preview** environments:
   - `PORTA_API_BASE`: Set this to your exact API URL (e.g., `https://<YOUR_API_SUBDOMAIN>`).
   - `CF_ACCESS_CLIENT_ID`: The Client ID from Step 2.
   - `CF_ACCESS_CLIENT_SECRET`: The Client Secret from Step 2.
3. If you use `PORTA_REQUIRE_AUTH`, add your `PORTA_ACCESS_TOKEN` in the same way.

**5. Route Frontend Traffic Through the Proxy**
By default, the Porta frontend tries to fetch the API directly. To force it to use the secure Edge Proxy:
1. Confirm your `.env.production` file does **not** define `VITE_API_BASE`.
2. Without `VITE_API_BASE`, the frontend falls back to root-relative API paths (`/api/*`), routing traffic through the Cloudflare Pages Edge proxy. `PORTA_BASE_PATH` only changes the frontend asset, router, and PWA paths.
3. Run `pnpm deploy` again.

> **Backwards Compatibility Note:** If `VITE_API_BASE` is defined, the frontend
> bypasses the Pages Edge proxy and connects directly to the backend. Use this
> only for local/LAN development or when the backend has its own authentication;
> never point it at an unprotected public tunnel. It does not work together with
> `PORTA_REQUIRE_AUTH`, because the browser keeps the token for the frontend's own
> address. The Edge proxy skips Service Token injection when the
> `CF_ACCESS_CLIENT_ID` variables are missing.

### 6. Start the proxy + named tunnel

Only start the tunnel after the Backend API Access application and its Service
Auth policy are active:

```bash
pnpm dev:cloud
```

This reads `PORTA_TUNNEL_NAME` and `PORTA_CLOUDFLARED_CONFIG` from `.env`, then
starts the proxy and `cloudflared tunnel run` together.

After the tunnel connects, verify that an unauthenticated request is rejected:

```bash
curl -I https://<YOUR_API_SUBDOMAIN>/api/health
```

Expect an Access redirect or a `403` response. A `200` response means the API
is publicly reachable; stop the tunnel and fix the Access policy before use.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow, branch
strategy, and PR guidelines.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

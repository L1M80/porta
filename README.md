# Porta

[![CI](https://github.com/L1M80/porta/actions/workflows/ci.yml/badge.svg)](https://github.com/L1M80/porta/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Version](https://img.shields.io/badge/version-1.0.0-green)

Porta is a self-hosted chat interface for [Antigravity](https://antigravity.google/),
Codex and Claude Code. Continue a session on your phone or bring several agents
into [one shared thread](docs/threads.md).

The **server** talks to agents on your computer or on machines you connect.
The **web app** runs in a browser and can be [installed as a PWA](docs/pwa.md).

<p align="center">
  <img src="docs/screenshot.png" alt="Porta — desktop and mobile" width="720">
</p>

<p align="center">
  <img src="docs/demo.gif" alt="Porta mobile demo" width="360">
</p>

**Upgrading from 0.x?** Update the web app and proxy together. The new web app
expects the versioned chat API. The target selector is gone: Porta shows both
Antigravity apps together. Antigravity is still the default. See
[agent setup](docs/threads.md#what-you-need) to enable Codex or Claude Code.

## Quick start

Use a current patch release of **[Node.js](https://nodejs.org/) 22 or 24**
and **[pnpm](https://pnpm.io/) 10**.
Choose at least one agent:

- **Antigravity** (the default): start Antigravity on the machine running Porta.
- **Codex or Claude Code**: install the CLI and sign in. Before starting Porta,
  set `PORTA_AGENTS=codex,claude-code` in `.env` (or name just one). Neither
  requires Antigravity. To use all three, include `antigravity` in the list.

```bash
git clone https://github.com/L1M80/porta.git
cd porta
pnpm install
cp .env.example .env   # edit if needed — see comments inside
pnpm dev               # proxy (:3170) + web (:3070)
```

Open [the web app](http://localhost:3070). To start in an existing folder,
choose **Add project** in the sidebar. You browse the server's folders, not
your phone's. Use **+** beside a saved project to start another thread there.
Removing the shortcut does not delete the folder or chats.

### LAN access

By default Porta listens on the local machine and does not require a token.
Anyone who can reach an unprotected server can use your agents. On a trusted
LAN, set **all three** values in `.env` before starting or restarting Porta.
Use this machine's private IP and generate a fresh token using the command in
[`.env.example`](.env.example).

```dotenv
PORTA_HOST=192.168.1.23
PORTA_REQUIRE_AUTH=1
PORTA_ACCESS_TOKEN=<your-generated-token>
```

Run `pnpm dev`, then open `http://192.168.1.23:3070` from another device on
the same network. The proxy's default address is `http://192.168.1.23:3170`.
Both use `PORTA_HOST`; no separate Vite command is needed.

On the first visit, append `?access_token=<token>` to the web UI address.
Porta sets an HttpOnly cookie and redirects to a clean URL. Treat the original
URL like a password: it may be logged. HTTP does not encrypt the token or
your conversations. Use HTTPS on an untrusted network.

For a local name such as `desktop.local`, also set `PORTA_ALLOWED_HOSTS` to that
name. The proxy rejects public IPs and requires `PORTA_ALLOW_WILDCARD=1` for
wildcard binds (`0.0.0.0`, `::`). Prefer a specific address.

## Why Porta?

Porta sends messages, agent activity and attachments instead of streaming a
desktop. Open chats use WebSockets for live updates. The sidebar and workspace
list refresh periodically. Large histories and images still use bandwidth.

### Where your data goes

- Shared threads and their pictures are stored on the server (by default in
  `~/.porta`). Agents also keep their own sessions. The browser can store drafts
  and unsent messages on each device.
- Devices viewing a thread receive its contents. In the Cloudflare setup below,
  traffic passes through Cloudflare. Connected machines, agent providers and
  tools such as MCP servers may receive prompts, code, files or tool inputs.
- [Phone notifications](docs/pwa.md#notifications) are optional. Their encrypted
  payloads travel through the browser's push service. A device may display a
  message preview on its lock screen.

## Shared threads

One topic can stay in one thread, even when the participants change. Discuss a
design with Codex, invite Claude Code to challenge it, choose which earlier
messages it gets to read, and let the two answer each other within a limit that
you set. You see the same thread on all your devices, also after a restart.

For a concrete task, type `/goal` followed by the outcome in a thread with at
least two agents. The [goal and optional limits](docs/threads.md#work-toward-a-goal)
work with direct questions, open discussion or turns in order. Choose **Start**,
or **Save** to add a goal to the current discussion. If everyone goes quiet,
an agent checks progress. A different agent verifies the result.

[Shared threads](docs/threads.md) explains how this works, what the agents are
allowed to do, and how to use the agents on your other machines.

## Limitations

- **One trusted user.** Porta does not isolate users or give them separate
  accounts. Anyone you admit can see conversations and act as you.
- **No built-in editor or terminal.** Agents can still read files, edit code
  and run commands with the permissions you give them. Projects select a
  working folder, not a filesystem sandbox. Only open folders you trust.
- **Agent-specific capabilities.** [Permissions](docs/threads.md#permissions)
  depend on the agent. **Auto** delegates review to the agent; it is not
  blanket permission for every action or MCP call.

### Platform support

| Tier       | Platform    | Status                                               |
| ---------- | ----------- | ---------------------------------------------------- |
| **Tier 1** | Linux (x64) | Developed and tested on real hardware                |
| **Tier 2** | Windows     | Tested on real hardware; less extensively than Linux |
| **Tier 3** | macOS       | Not tested in CI or on hardware by maintainers       |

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
  Browser -- HTTPS --> Login["Access: user login"]
  Login --> Pages["Pages: web app and API function"]
  Pages -- service token --> API["Access: API policy"]
  API --> Tunnel --> Proxy["Porta server :3170"]
  Browser -. local dev .-> Vite["Web app :3070"] --> Proxy
  Proxy --> Agents["Antigravity, Codex, Claude Code"]
```

The quick start does not require Cloudflare. For remote use, a tunnel connects
Cloudflare to your server without opening an inbound router port. **The tunnel
does not authenticate users.** In the setup shown here, Cloudflare Access
checks who may reach the web app and which service may call the API. These
checks depend on the policies you configure; Porta does not enforce them itself.

### Option A: Quick Tunnel (temporary testing)

[Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)
provide a temporary public URL for testing. The URL is not a password. Do not
publish an unauthenticated Porta service this way. Use the setup below for
regular remote access.

### Option B: Named tunnel + Pages (recommended for regular remote use)

This is the stable pattern for ongoing remote access. It requires:

- A **Cloudflare** account
- **Cloudflare Tunnel** (`cloudflared`) installed and authenticated
- A **Cloudflare Pages** project for the web app and its API function
- A domain managed by **Cloudflare** for the tunnel hostname
- [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/)
  policies for both the frontend and the API

### 1. Configure `.env`

Set the proxy runtime and Cloudflare-related variables in `.env`:

```bash
# .env
PORTA_HOST=127.0.0.1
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

### 3. Configure the web build

Leave `VITE_API_BASE` **unset** for this setup. By default the browser calls
`/api/*` on the same origin, so the Pages Function forwards requests to the
API. Setting `VITE_API_BASE` makes the browser connect directly instead, without
the Function's service credentials. Do not put secrets in `VITE_*` variables.

An optional `.env.production` in the repository root can set
`PORTA_BASE_PATH=/porta` if the web app is hosted under `/porta/`. This changes
the app's assets, router and PWA paths, not the root-relative API paths.

### 4. Protect the frontend and API before connecting them

Use separate [Access applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/)
for the web app and the API. CORS and host checks are not authentication.

1. **Frontend:** require user login and restrict the policy to the intended
   account. Cover the custom domain and the production `pages.dev` hostname.
   [Preview deployment access](https://developers.cloudflare.com/pages/configuration/preview-deployments/#customize-preview-deployments-access)
   is a separate setting. Protect or disable other deployment URLs as well.
2. **API:** protect the tunnel hostname. Create a
   [service token](https://developers.cloudflare.com/cloudflare-one/access-controls/service-credentials/service-tokens/)
   for the Pages Function, and allow that token with a **Service Auth** policy.
   It identifies the Function, not the person using the browser.
3. **Pages:** configure these server-side bindings for **Production**. Use
   secrets for credentials. Do not copy production credentials to Preview;
   use a separate protected test backend if previews need API access.

   | Binding | Value |
   | --- | --- |
   | `PORTA_API_BASE` | API origin, e.g. `https://<YOUR_API_SUBDOMAIN>` |
   | `CF_ACCESS_CLIENT_ID` | Service token client ID |
   | `CF_ACCESS_CLIENT_SECRET` | Service token client secret |
   | `PORTA_ACCESS_TOKEN` | Same token as the proxy, if `PORTA_REQUIRE_AUTH=1` |

The Function supplies the service credentials when configured. It does not
replace the frontend login policy. Keep the proxy on loopback and do not
expose a second, unprotected route to it.

### 5. Deploy the web app

```bash
pnpm run deploy
```

This builds the web app and deploys the Pages project named by
`PORTA_CF_PROJECT`. Redeploy after changing Pages bindings. Before starting
the tunnel, verify that a signed-out visit to each frontend address requires
login or is denied.

### 6. Start the proxy and named tunnel

```bash
pnpm dev:cloud
```

This starts the proxy and `cloudflared` using `PORTA_TUNNEL_NAME` and
`PORTA_CLOUDFLARED_CONFIG` from `.env`. Check the configured addresses
without credentials:

```bash
curl -I https://<YOUR_PAGES_DOMAIN>/
curl -I https://<YOUR_PAGES_DOMAIN>/api/threads
curl -I https://<YOUR_API_SUBDOMAIN>/api/health
```

For the policies above, expect an Access login redirect or denial, not a
successful response. If a route unexpectedly returns `200`, stop the tunnel
and check the policy for that hostname and path. The proxy can return a
minimal health response without a Porta token, so health alone does not
establish whether the rest of the API is protected. Finally, sign in on your
own device and check that the sidebar loads and live updates work.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development workflow, branch
strategy, and PR guidelines.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Goals now work with any speaking policy: direct questions, open discussion
  or turns in order. Add or edit a goal without stopping the discussion.
  Agents follow the chosen policy, check progress if the conversation goes
  quiet, and seek independent verification before marking a goal complete.
  Turn, time and token limits can be combined for a goal.

## [1.0.0] - 2026-12-29

**Upgrade:** Deploy the web app and proxy together. Antigravity stays enabled
by default. [Configure additional agents](docs/threads.md#what-you-need) only on
machines you trust. The target selector has been removed.

### Added

- Shared threads: one conversation can have several agents in it. Invite an
  agent into a running thread, choose which earlier messages it gets to read,
  and see on every device who wrote what. Threads stay available after a
  restart, and a turn that could not be finished says so instead of being
  repeated. See [Shared threads](docs/threads.md). (#156)
- Codex and Claude Code can be used next to Antigravity. Porta lists their
  sessions, goes on with them, even while they are open in a terminal or an
  editor, streams their answers, and passes their permission requests on to you.
  They have the models and the permission levels of their own apps.
  Both are off until you set `PORTA_AGENTS=antigravity,codex,claude-code`.
  (#156)
- A new chat can begin with several agents. (#156)
- **Add project** saves a folder on the server even without an open workspace.
  Start threads there from any device. Removing a shortcut keeps the folder and
  chats intact. (#180)
- The search covers threads and the sessions of all agents, by title, project
  and text. It says when it could not look everywhere. (#156)
- Agents can answer each other with turn or time limits and an optional token
  budget. In open discussions, **Everyone** stays selected between messages;
  stopping an individual reply does not pause the group. (#156)
- In a multi-agent thread, use **Work toward a goal** or `/goal` to hand off
  work and verification without a turn cap. The team pauses for blockers and
  reports an independent verdict separately from time or budget exhaustion.
- An agent set to **Auto** (called **Approve for me** in Codex) can
  review its own actions when it answers another agent or joins a discussion.
  Other levels, including **Full access**, do not carry over. (#156)
- Agents that could join in first say how much they want to speak,
  from 0 to 1, and the highest number goes first. The thread shows the numbers
  below the message. You set how high a number has to be. What you write is for any
  of them then, unless you choose the recipients. (#156)
- Messages in a shared thread can have pictures. The pictures of a session or a
  chat come along when it becomes a thread. (#156)
- Agents on other machines: `pnpm connect` offers the agents of one machine to
  the Porta server on another one. (#156)
- When Porta has several agents, each of them says what it does right now, such as
  “Codex Thinking…” or “Claude Code Needs your answer”, at the top of a chat and
  below its messages. (#156)
- Notifications reach a phone or tablet while Porta is closed or the screen is
  locked, also an iPhone or iPad that has Porta on its home screen. They tell you
  when an agent asks something or has finished, except while you have that chat in
  front of you. On a computer, the page of a chat shows them as before. See
  [Notifications](docs/pwa.md#notifications). (#67)
- A chat with Antigravity says when the connection to Porta is lost, and that it
  tries again. (#156)

### Changed

- The proxy translates what Antigravity sends into a versioned contract, and the
  web app renders only that. Update the proxy together with the web app: the new
  web app asks for it when it meets an older proxy. An older web app keeps
  working with the new proxy. (#156)
- Porta stores shared threads in `~/.porta`, or in `PORTA_DATA_DIR`. (#156)
- A permission request shows the whole path. (#156)
- Pictures from other websites appear as links. Files on your machine still
  appear as pictures. (#156)

### Removed

- The setting Target AI Engine, with its menu at the top of each chat. Porta
  always shows the chats of both Antigravity and Antigravity IDE. (#156)

### Fixed

- Moving a draft remembers its exact destination even before the next keystroke.
  Open workspaces refresh while the app is visible and when it resumes. (#181)
- Before reporting that a queued prompt disappeared, Porta checks earlier pages
  for replies completed in another Codex window. (#181)
- Codex keeps the reviewer you chose for MCP calls until the turn ends. (#156)
- A double tap cannot answer another agent's request. Permissions chosen for
  a new chat do not carry over to the next one. (#156)
- Drafts keep their recipients across reloads. An invited session keeps its
  earlier messages to itself, and all agents can answer the first message. (#156)
- The limit of turns still applies when you lower it. A single listener also
  has to meet the minimum before joining in. (#156)
- Porta reads the earlier permission lists from a server or a saved machine,
  and retires old phone-style notification subscriptions on computers. (#156)
- When Antigravity stops with an error, its chat says why. (#156)
- A chat with Antigravity says when a search or an edit failed or was canceled, and
  names the right lines of a file that was read. (#156)
- A file access that you denied no longer looks like one that you allowed. (#156)
- A numbered list goes on counting after a block of code, and copied code keeps
  characters such as `<`. (#156)
- On a phone, chats and threads can be deleted from the list. The button for it only
  appeared under a mouse.
- The search also opens while the list is collapsed, and on a phone the list no
  longer cuts it off.
- The end of a chat stays in sight when the message field grows or something appears
  above it.
- Revert works in conversations with more than 100 steps, and says when it did not
  work. (#156)
- When you come back to a chat while the agent works, no messages are missing any
  more, and Revert goes back to the message that you chose. (#156)
- After Stop, Revert, a lost connection or a message that could not be sent, the
  chat shows the rest of the answer and no longer looks as if the agent still
  worked. (#156)
- A chat no longer keeps messages that were taken back on another device or in
  Antigravity itself. (#156)
- Answers keep up on a phone line when there is a picture in the chat. Porta sent
  the picture again and again while the agent worked. (#156)
- A message no longer appears twice when you lock your phone right after sending
  it. One that could not be sent stays in its own chat, even after a reload, until
  you send it again, edit it or discard it. (#156)
- What you write while a new chat starts goes along to that chat. (#156)
- Porta starts with the model that Antigravity itself starts with. The one it used
  so far does not exist any more, so the menu showed no name. (#156)
- A message that could not be sent no longer drains the battery. (#156)
- On a slow line, older text no longer replaces newer text. (#156)
- A chat that could not be loaded says so and tries again. (#156)
- A chat whose latest steps have nothing to show loads the messages before them
  by itself. (#156)
- A card at the end of a chat stays in its place when you open it. (#156)
- New steps and permission requests keep appearing after large steps, such as
  pictures, and after steps that cannot be read. Those no longer look like messages
  from you. (#156)
- An answer to a permission request that could not be sent says so and can be
  sent again. A request that is not open any more closes. (#156)
- A request whose answer had no effect offers its buttons again. (#156)
- Your answer only counts for the permission request that you saw. After an undo
  in Antigravity itself, it could apply to another one, or the same request
  could not be answered again. (#156)
- Pictures that you attach stay with their chat when you open another one, and
  Porta says so when there are more than five. (#156)
- When the app opens while Porta cannot be reached, it keeps trying and then goes
  to your project. It used to stay on a page without a project. (#156)
- A link to a file in an answer is plain text. It used to open an empty page.
  (#156)
- A new chat no longer begins outside of its project while Porta does not know the
  folder. When Antigravity does not have the project, you choose another one. (#156)
- The search shows the titles of Antigravity's conversations instead of their IDs,
  and finds them by title. It reads each step only once, so conversations with
  more than 500 steps no longer slow it down by many seconds. (#156)
- A chat goes on after Antigravity was restarted in the middle of an answer.
  (#156)
- While Antigravity and Antigravity IDE run at the same time, a new chat always
  starts, the search looks into both, and the start page keeps to one project.
  (#156)
- The text stays in place while older messages load. (#156)
- On a phone, wide tables scroll sideways instead of breaking up words, and two
  fingers no longer close a picture. (#156)
- The close icon shows both of its strokes. (#156)

## [0.17.0] - 2026-12-28

### Changed

- The LAN guide now distinguishes the web UI (3070) from the proxy (3170)
  and enables the shared access token before starting either. Thanks to
  @johnjheejin for clarifying the ports and startup command. (#155)
- The remote access guide describes where data goes, the separate login and
  API policies and how to check them.
- Requests that change something need the content type `application/json`. This
  matters only if you use the API with your own scripts.
- Warnings and errors of the proxy also appear in the terminal, not only in
  `logs/proxy.log`.

### Fixed

- The installed app keeps the top of the screen clear on iOS 26 and later.
  Remove and re-add an older home-screen installation to get the change. (#166)
- Porta finds Antigravity 2.43 again, which has no HTTPS port any more, and lists
  its conversations of every project.
- On macOS and Windows, Porta no longer skips the hub of Antigravity 2.x because of
  the name of its program (`agy`).
- A malformed WebSocket request, or a client that disconnects while its request
  is refused, no longer stops the proxy.
- Live updates work at every address where you open the web app. You need
  `PORTA_CORS_ORIGINS` only if a server in front of Porta hides that address, or
  for a name of your own over plain HTTP, such as `http://porta.lan`.
- When the conversations cannot be loaded, the empty sidebar says why.

### Security

- Updated Hono, its Node adapter, ws, React Router and affected build and
  test dependencies. (#181)
- With `PORTA_REQUIRE_AUTH`, Porta asks for the access token on `PORTA_PORT` as
  well, not only in front of the web app. If you use it, add
  `PORTA_ACCESS_TOKEN` to your Cloudflare Pages project, and send it in your own
  scripts.
- The built web app (`scripts/start-prod.mjs`) asks for the access token as well.
  Until now, `PORTA_REQUIRE_AUTH` had no effect there.
- The proxy and the Cloudflare Pages function refuse changes that a page of
  another website makes the browser send. The function also refuses WebSocket
  connections from there.
- A page on another port of the same machine counts as another website now. If you
  set `VITE_API_BASE` and open the web app at another port than `PORTA_WEB_PORT`,
  add its address to `PORTA_CORS_ORIGINS`.
- If you open the web app over plain HTTP under a name of your own, or through a
  server that hides its address, add that address to `PORTA_CORS_ORIGINS`. Porta
  needs it for sending as well now, not only for live updates.
- Other websites cannot show Porta in a frame any more. In an invisible one, they
  could make you click on something without knowing. To show Porta in a dashboard,
  add the address of the dashboard to `PORTA_CORS_ORIGINS`, or for Cloudflare Pages
  to `packages/web/public/_headers`.
- With its own port, the proxy answers only to IP addresses, `localhost`, the
  names in `PORTA_ALLOWED_HOSTS`, and the names of `http://` addresses in
  `PORTA_CORS_ORIGINS`. Otherwise another website could use its name to read your
  conversations. If `PORTA_HOST` lets other devices in, names like `desktop`,
  `desktop.local` and `desktop.lan` work as well. Tunnels need no change.
- A file that is shown as a preview cannot run scripts.

## [0.16.4] - 2026-12-23

### Changed

- Hub discovery regression coverage now checks that the loopback probe
  receives the daemon file's CSRF token in the `x-codeium-csrf-token` header,
  not only that the discovered instance keeps it. No runtime behavior
  changes. (#150)

## [0.16.3] - 2026-12-03

### Fixed

- Language Server discovery now reads `hub_*.json` daemon files written by
  Antigravity 2.x `agy --hub`, so the hub is found with its real CSRF token
  instead of being dropped as unreachable. (#146, #147)

## [0.16.2] - 2026-09-09

### Fixed

- Web and tool permission requests now display Allow/Deny controls instead of
  leaving Antigravity headless conversations waiting without a visible
  confirmation. The card shows the requested target and tool details. (#139, #140)
- Permission controls recover after a failed response and handle successive
  requests on the same tool step. Pending web/tool approvals also trigger the
  existing optional browser notifications. (#140)

## [0.16.1] - 2026-09-04

### Changed

- Documented the complete Cloudflare named tunnel ingress configuration and
  validation flow, including explicit custom config path handling. (#135)
- Added regression coverage for preserving the selected target engine across
  page reloads and WebSocket reconnection after app resume. (#134)

### Security

- Named tunnel setup now requires Cloudflare Access before the proxy is exposed
  and includes an explicit check that unauthenticated API requests are rejected.
  (#135)
- Updated the web dependency graph from #131 and enforced patched transitive
  versions for `@babel/core`, `@humanfs/node`, `brace-expansion`, `esbuild`,
  `fast-uri`, `js-yaml`, `nanoid`, `postcss`, `serialize-javascript`, and
  `undici` after the release security audit.

## [0.16.0] - 2026-08-17

### Added

- Added an app target selector for switching between all discovered engines,
  Antigravity, and Antigravity IDE. The selected target is preserved across
  HTTP requests, conversation mutations, and WebSocket updates. (#128)
- Porta can now start a standalone Antigravity CLI/core when no Language Server
  is available, with configurable binary selection and clean shutdown handling.
  (#127)
- Added a native production runner for launching the built proxy and web
  preview together with project environment settings. (#127)

### Changed

- Conversation histories are restored from session storage and refreshed in
  the background, reducing blank loading states on mobile reloads. (#128)

### Fixed

- Chat auto-scroll now follows asynchronous content growth when the user is
  already near the bottom. (#128)
- Language Server discovery now invalidates stale routing state after
  unavailable or not-found RPC responses and supports headless `agy` discovery
  and CLI conversation storage. (#127)
- Command-action responses once again use the payload expected by Antigravity.
  (#127)

### Security

- Production previews retain Vite host validation by default while still
  supporting explicitly configured allowed hosts. (#127)
- Updated React Router and Hono to versions containing upstream fixes for
  remote code execution, cross-site scripting, denial-of-service, and related
  request-handling vulnerabilities.

## [0.15.0] - 2026-08-03

### Added

- Antigravity subagent activity is now shown as rich status cards with agent
  roles, types, prompts, tool actions, and execution states. (#122)

### Fixed

- Subagent cards now support both current native `invokeSubagent` payloads and
  older captures where invocation arguments are stored on the preceding planner
  response. (#124)
- Multiple invoked subagents are all displayed, and `define_subagent`,
  `send_message`, and `manage_subagents` are rendered with tool-specific
  details. (#124)
- Pending, running, completed, canceled, interrupted, invalid, and failed
  subagent states are now visually distinguishable. (#124)

### Security

- Updated `brace-expansion` to a version containing upstream regular-expression
  denial-of-service fixes. (#118)

## [0.14.0] - 2026-07-26

### Added

- An optional Windows deployment recipe can now keep Porta and a Cloudflare
  Tunnel available with a self-healing scheduled watchdog, ownership-tracked
  process lifecycle, validated configuration, and a safe stop/uninstall path.
  (#110)

### Security

- Public Vite deployments can now require token authentication for every HTTP,
  API, and WebSocket request. The access gate validates deployment settings and
  fails closed for missing or malformed credentials. (#110)
- Updated `brace-expansion`, `@hono/node-server`, Hono, and `fast-uri` to
  versions containing upstream security fixes. (#111, #114)

## [0.13.0] - 2026-07-13

### Added

- File permission requests delivered through `requestedInteraction.permission`
  are now shown as actionable read/write approval cards and respond through the
  matching generic permission interaction. (#103)

### Changed

- Conversation discovery now ranks Language Server and disk-only conversations
  together by recency and returns at most 100 entries, preventing repeated
  warm-up eviction loops while keeping newer unloaded conversations available.
  (#100)

## [0.12.0] - 2026-06-30

### Added

- Sidebar conversations can now be grouped by Antigravity desktop project names
  loaded from local project metadata, while still falling back to workspace
  names when project metadata is unavailable. (#102)

### Changed

- Workspace lists are sorted by recent conversation activity, and active
  workspaces without history stay easy to find near the top. (#99)
- Workspace-less and warm-up conversations are now shown under a "No Workspace"
  sidebar group instead of being hidden, making archived conversations
  reachable again. (#99)

### Fixed

- Quick start documentation now points to the configured Vite dev UI port
  (`3070`) instead of the Vite default (`5173`). (#104)

## [0.11.0] - 2026-06-21

### Added

- `pnpm dev:cloud` now supports `PORTA_CLOUDFLARED_CONFIG`, and `.env`
  parsing allows inline comments while preserving quoted `#` characters. (#93)

### Fixed

- **Antigravity ask-question prompts are now visible and actionable in the web
  UI** with selectable options, Skip/Submit actions, and write-in responses
  for custom answers. (#76, #96)
- **Conversation discovery now scans the active Antigravity app-data tree**
  reported by daemon/process discovery instead of always using the legacy
  directory, reducing disk-only conversations and avoiding repeated warm-up
  retries for conversations no running Language Server can load. (#94)

### Security

- Updated Hono to 4.12.25 for upstream security fixes. (#89)
- Updated Undici to 7.28.0 and Vite to 8.0.16, including upstream security
  fixes and dev tooling updates. (#90)

## [0.10.0] - 2026-06-17

### Added

- **Container and reverse-proxy deployments are now easier to run** with
  container-aware Language Server discovery, explicit wildcard bind opt-in via
  `PORTA_ALLOW_WILDCARD=1`, configurable Vite dev host allowlists, and
  `PORTA_BASE_PATH` support for subpath-hosted frontend assets, routing, and
  PWA scope. (#85)

### Fixed

- Daemon Language Server entries now require a valid `GetWorkspaceInfos`
  network response before being kept, preventing stale daemon files from
  selecting unrelated local HTTP services in container deployments. (#85)
- Proxy steps responses now cap effective payload size across `limit`, `tail`,
  default fetches, and corrupted-step placeholders. (#86)

### Security

- Proxy error responses now redact raw thrown values and upstream RPC details,
  returning only safe client-facing messages while logging full details
  server-side. (#86)

## [0.9.0] - 2026-06-16

### Added

- Language Server discovery now scans both `~/.gemini/antigravity/daemon` and
  `~/.gemini/antigravity-ide/daemon`, so IDE-based Antigravity sessions are
  discovered out of the box. (#78)

### Fixed

- **Antigravity 2.x routing and workspace display now recover correctly** when
  conversations are disk-only, stored as `.db` files, or returned by an
  unscoped hub Language Server. Porta now persists conversation affinity,
  warms disk-only conversations, and keeps workspace metadata available after
  proxy restarts. (#75, #81)
- **Language Server RPC port discovery now rejects false-positive HTTP ports**
  by requiring `GetWorkspaceInfos` probes to return `200 OK`, preventing local
  non-RPC services from being selected as the Antigravity RPC endpoint. (#75,
  #81)
- **LAN/VPN development origins now work with `PORTA_HOST`** by binding the
  Vite dev server to the configured host and adding that host to proxy CORS
  allowlists. (#75, #81)
- Workspace names now decode URI path segments consistently and collapse
  Antigravity playground conversations under a stable sidebar label. (#75, #81)
- Draft text is now preserved more reliably while switching between
  conversations and new-message state. (#75, #81)

### Security

- Hardened markdown URI sanitization by stripping unsafe control characters
  before protocol checks. (#75, #81)
- Updated Vitest development dependencies. (#63)

## [0.8.0] - 2026-06-09

### Added

- **Browser notifications can now alert users when an agent run completes or
  approval is requested**, with a Settings toggle and permission handling for
  supported browsers. (#66, #69)

### Fixed

- **Antigravity generated implementation plans are now visible in chat** as a
  dedicated Implementation plan panel, including live display during active
  runs and pinned placement above the assistant response after completion.
  (#65, #71)

## [0.7.0] - 2026-06-02

### Fixed

- **Antigravity 2.x conversation metadata is now normalized** so workspace and
  conversation history discovery continues to work when the Language Server
  reports workspaces under `trajectoryMetadata`. (#56, #57)
- **Localized Windows `netstat` output is now parsed without relying on the
  English `LISTENING` state**, fixing local Language Server discovery on
  non-English Windows installations. (#52, #59)

### Security

- Bumped vulnerable `brace-expansion` transitive dependency versions in the
  lockfiles. (#53, #54)

## [0.6.0] - 2026-05-12

### Fixed

- **Terminal command approvals now use the current Antigravity LS interaction
  shape** by sending `permission.allow` to `HandleCascadeUserInteraction`,
  fixing `unexpected user interaction type: not permission` errors when
  approving or rejecting proposed commands. (#47)

## [0.5.0] - 2026-05-04

### Added

- **Cloudflare Access secured API proxy** — Cloudflare Pages can now route
  relative `/api/*` requests through a Pages Function that injects
  server-side Cloudflare Access service token headers for the protected backend
  API. The setup documentation now requires protecting both the Pages frontend
  and backend API with Cloudflare Access. (#40)
- Local Vite dev proxy support for `CF_ACCESS_CLIENT_ID` and
  `CF_ACCESS_CLIENT_SECRET`, making protected API development easier. (#40)

### Fixed

- **Deleted conversations now disappear from the sidebar immediately** after a
  successful delete request, instead of waiting for the next full refresh. (#42)
- Cloudflare Pages deploys now run Wrangler from the web package directory and
  deploy `./dist`, matching the Pages Functions layout. (#40)
- The Pages API proxy strips upstream `Set-Cookie` headers so backend
  Cloudflare Access cookies cannot overwrite the frontend Access session. (#40)

### Security

- Bumped `happy-dom` and related transitive dependencies. (#35)

## [0.4.0] - 2026-03-28

### Added

- **Zero-config remote access via Tailscale** — new `pnpm dev:tailscale`
  command discovers the Tailscale IPv4 address, binds the proxy and web app to
  it, and configures CORS for the Tailscale origin. (#34)

### Changed

- The exposure guard now permits Tailscale CGNAT addresses only when explicitly
  enabled with `PORTA_TAILSCALE=1`. (#34)

## [0.3.0] - 2026-03-14

### Added

- **Settings screen** — new settings panel accessible from the sidebar gear
  icon (⚙). Users can now configure persistent preferences that survive across
  sessions. Settings are stored globally in `localStorage`. (#5, #11)
- **Default model setting** — choose which model is pre-selected for new
  messages, instead of relying on the hardcoded constant.
- **Default planner type setting** — choose between Fast (conversational) and
  Plan (multi-step structured) as the default planner mode.
- New `useClientSettings` hook for global settings management with cross-tab
  sync via `storage` events.
- `SettingsPanel` component at `/:projectSlug/settings` route.
- `IconGear` and `IconChevronLeft` SVG icons.

### Fixed

- **PWA stale cache on deploy** — `index.html` is no longer precached by the
  Service Worker, and the `NavigationRoute` has been removed. Navigations now
  always hit the CDN, ensuring deployments take effect on the next reload
  without requiring users to clear caches or re-add the PWA. (#11)

### Changed

- Branch naming lint now bypasses the `develop` integration branch. (#13)

### Security

- Bumped `undici` to 7.24.1 (GHSA advisory). (#9)
- Bumped `express` and `cookie` in proxy dependencies. (#3)

## [0.2.0] - 2026-03-11

### Added

- **Inline command approval UI** — when the agent proposes a command and waits
  for user confirmation (`CORTEX_STEP_STATUS_WAITING`), the web chat now
  displays Approve / Reject buttons directly on the command card, with a
  pulsing "Waiting for approval" indicator. Users no longer need to leave the
  web interface to resolve pending actions.
- Proxy route `POST /api/conversations/:id/command-action` for command
  approve/reject via `HandleCascadeUserInteraction` RPC.
- `api.commandAction()` client method.
- Retry on failure: if the approve/reject request fails, buttons reappear so
  the user can try again.
- Unit tests for `CommandCard` (8 tests: visibility, callbacks, retry, display logic).
- Edge test for `proposedCommandLine`-only steps in `stepsToMessages`.

### Fixed

- Steps with only `proposedCommandLine` (no `commandLine`) were silently
  dropped by `stepsToMessages`, making it impossible to render waiting
  command cards. Now included in the fallback chain.

## [0.1.0] - 2026-03-10

Initial public release.

### Added

- Local proxy server bridging the browser to the Antigravity Language Server
- Automatic LS discovery via daemon files (all platforms) and process scanning (Linux, macOS)
- React SPA with real-time conversation streaming over WebSocket
- Progressive Web App (PWA) — installable on mobile and desktop
- LAN access via `PORTA_HOST` private IP binding
- Remote access via Cloudflare Named Tunnel + Pages + Zero Trust
- Cross-platform support: Linux (Tier 1), Windows (Tier 2), macOS (Tier 3)

[Unreleased]: https://github.com/L1M80/porta/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/L1M80/porta/compare/v0.17.0...v1.0.0
[0.17.0]: https://github.com/L1M80/porta/compare/v0.16.4...v0.17.0
[0.16.4]: https://github.com/L1M80/porta/compare/v0.16.3...v0.16.4
[0.16.3]: https://github.com/L1M80/porta/compare/v0.16.2...v0.16.3
[0.16.2]: https://github.com/L1M80/porta/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/L1M80/porta/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/L1M80/porta/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/L1M80/porta/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/L1M80/porta/compare/v0.13.0...v0.14.0
[0.13.0]: https://github.com/L1M80/porta/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/L1M80/porta/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/L1M80/porta/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/L1M80/porta/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/L1M80/porta/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/L1M80/porta/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/L1M80/porta/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/L1M80/porta/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/L1M80/porta/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/L1M80/porta/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/L1M80/porta/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/L1M80/porta/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/L1M80/porta/releases/tag/v0.1.0

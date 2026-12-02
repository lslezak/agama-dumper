# Agama Web UI Demo – Design Notes

Design, invariants and rationale for maintainers and AI assistants. Usage and commands are in
[README.md](README.md). Section numbers (§) are referenced from code comments.

## 1. Goal and non-goals

A static, read-only online demo of the **unmodified** Agama web UI. A Service Worker (SW) replays
pre-recorded REST responses; no Agama backend or VM is involved.

Non-goals: changing server state (except the UI language), running or simulating an installation,
terminal, log download, real WebSocket events.

Hard constraint: nothing in the Agama sources, `package.json` or build is modified. The only
touched Agama artifact is the **copy** of `dist/index.html` in the output site (one `<script>` tag).

## 2. Facts about the Agama UI that drive the design

Verified in `agama/web/src`. Re-check them when adapting to a new Agama release.

| # | Fact | Consequence |
|---|------|-------------|
| F1 | REST calls use absolute `/api/...` paths (axios/XHR and `fetch`). | The SW sees all of them; the demo works in a sub-path. The host must not serve anything under `/api/`. |
| F2 | The UI opens WebSockets (`/api/ws`, `/api/terminal/ws`); `Connected.tsx` shows a spinner until `open`. SWs cannot intercept WebSockets. | Page-level fake WebSocket is required (§7.3). |
| F3 | Live updates arrive as WS events (`SystemChanged`, `ProposalChanged`, `IssuesChanged`, …) which trigger react-query refetches. | After a language change something must emit them (§6.3). |
| F4 | The UI language is **server state** (`GET /api/system` → `l10n.locale`); changed by `POST /api/action {"configureL10n": {"locale": "de_DE.UTF-8"}}` then invalidating `system`. The UI never reads the browser language. | The SW is stateful for the language and handles this one POST specially; the very first `/api/system` must already be in the browser's language. |
| F5 | Language-dependent endpoints are marked `x-agama-translated` in OpenAPI. The dumper records them per language (`dump-<lang>.json`), the rest in `dump.json`. | The SW picks the file by current language. |
| F6 | `App.tsx` calls `GET /api/private/storage_model` on every page; storage pages use `GET /api/private/solve_storage_model?model=<json>`. These "private" endpoints are **not in OpenAPI**. | Dumper has a hard-coded table of private endpoints (§5.1); the SW handles `solve_storage_model` itself. |
| F7 | `GET /api/auth` must return 200 or the UI redirects to `#/login`. | SW emulates `/api/auth`. |
| F8 | Hash router; `index.html` is the only HTML page; assets are referenced relatively. | Any static host works. |
| F9 | `webpack.config.js` copies a fixed file list to `dist/`; `index.html` is minified and has inline scripts before the app. | Do not patch webpack; demo files are added by our own assemble step; a synchronous classic `<script>` in `<head>` runs before the app. |
| F10 | `client/ws.ts` `isConnected()` compares `readyState` with `0` (`CONNECTING`). | The fake socket must behave like a real one: `CONNECTING`, then `OPEN` asynchronously. |

## 3. Architecture

See "How it works" and "Project layout" in [README.md](README.md).

## 4. Toolchain rules

- Bundler: **esbuild**, three bundles: `boot.js`, `sw.js`, `ui.js`+`ui.css`. Run by `assemble`;
  `build-demo --watch` for development.
- **React and PatternFly are not dependencies of this repo.** They are resolved from
  `<web>/node_modules` of the Agama checkout (`--web`, default `./agama/web`; esbuild
  `nodePaths`, tsc `paths`). This guarantees identical versions/class prefixes (`pf-v6-`) with the
  host UI. Consequence: a new Agama release with incompatible PatternFly/React breaks the `ui`
  bundle at compile time; `agama-demo check` type-checks the `ui` code against the checkout as an early
  warning.
- Import PatternFly components from their **component directories** via `demo/ui/patternfly.ts`, never
  from `@patternfly/react-core` (the barrel prevents tree-shaking: CSS grew from 241 kB to 1.3 MB).
  Ship only component CSS, not PatternFly's global `base.css` (Agama's `index.css` already provides
  tokens and theme classes; the demo UI follows its dark/high-contrast classes on `<html>`).
- `boot.ts` and `demo/sw/` must stay **dependency-free** (critical path, `boot.ts` runs
  synchronously before the Agama bundle). Only the lazily loaded `ui` bundle uses React/PatternFly.
  Size reference: `boot.js` 4.5 kB, `sw.js` 7 kB, `ui.js` 79 kB gz, `ui.css` 22 kB gz.
- Other dev deps: `ajv` (validate), `playwright-core` (no browser download), `commander`, `tsx`.
  Node ≥ 22.
- `npm run check` runs `tsc --noEmit` per environment (page, worker, ui, tests, node).
- The Agama checkout is the developer's responsibility; the tool does not pin or manage it (it only
  prints `git describe`).

## 5. Dumper (`src/agama-dumper.ts`)

Records every OpenAPI `GET` endpoint (login, discovery from the OpenAPI document, per-language
files, only licenses referenced by a product) into `dump/<id>/`: `meta.json`, `dump.json`,
`dump-<lang>.json`. A 404 is recorded as `null` and replayed as 404.

### 5.1 Private endpoints

Table in `src/private-endpoints.ts`: currently `/api/private/storage_model` (not localized, may be
`null`). Not recorded: `solve_storage_model` (query-dependent, SW handles it), `download_logs`,
`list_logs`.

### 5.2 Rules

- **Record only when Agama is idle.** Changing language makes Agama recompute (software proposal,
  patterns); data fetched meanwhile is incomplete. After each language switch wait until
  `/api/status` has no progresses/tasks for 3 s, download, re-check idleness and retry (max 3). A
  recording that still shows a busy Agama is never written. (Without this 12 of 15 languages were
  half-computed.)
- **Canonical JSON**: keys sorted recursively, arrays keep order, 2-space indent, trailing newline.
  Re-recording the same system must give byte-identical files; git diffs show only real changes.
- **No timestamps** in any recorded file (the time is the git commit time).
- **Always-on normalization** of machine-specific values (the data is published). One rule table in
  `src/normalize.ts`; the tool prints each applied rule with a replacement count so a rule that stops
  matching after an Agama change is noticed.

  | Field | Replacement |
  |---|---|
  | `hardware.cpu`, `hardware.model` | `Demo CPU @ 3.00GHz`, `Demo Computer` |
  | non-empty `registrationCode`, registration `code` (registration data with `addons`, or add-on registration with `status: registered`) | `REGISTRATION-CODE` |
  | `macAddress` (except loopback) | `52:54:00:12:34:56`, `…:57`, … by order of appearance |
  | `udevIds`, `drive.model/vendor`, `description` of devices with a `drive` | disks `DISK1`, `DISK2`, …; ids keep only the bus type: `ata-DISK1`, `ata-DISK1-part1`, `dm-DISK1-part1`; drive model/vendor/description become `DISK1`; descriptions of partitions are kept |
  | non-loopback IPs, gateways, DNS, routes | documentation/private ranges, consistently mapped (`192.168.122.0/24`, `.123.`, … ; IPv6 `2001:db8:122:N::/64`; gateways `.1`…; hosts `.100`…; outside addresses `198.51.100.x` / `2001:db8:ffff::x`); loopback, default routes, `fe80::/64` kept |
  | libstorage SIDs (`sid`, action `device`, `physicalVolumes`, MD `devices`, `availableDrives`, `candidateDrives`, `availableMdRaids`, `candidateMdRaids`, `availableVolumeGroups`; the list comes from OpenAPI schemas) | renumbered 1, 2, 3… by order of definition, **per dump file** (every language is probed separately; SIDs change per probe) |

  Disk size and memory are kept (not identifying).
- **Disk identity**: one disk has several udev ids (`ata-`, `scsi-0ATA_`, `wwn-`…), and multipath
  disks appear several times (path devices share ids; the `/dev/mapper/…` device is linked only
  via `multipath.wireNames`; `dm-uuid-part1-mpath-<wwid>` is a partition of `dm-uuid-mpath-<wwid>`).
  Device names, ids (without partition suffix) and wire names are joined by union-find; each group
  is one disk with one number, identical across `/api/system`, `/api/proposal` and all language
  files. Unit tests cover multipath; the recorded VM has a single disk, so multipath is not
  verified with a real recording.
- Options: `--id` (default output dir name), `--title` (default product name), `--output` (default
  `dump/tumbleweed`), `--api` (single OpenAPI file, directory or URL; one-hour cache for URLs).
- `meta.json`: `id`, `title`, `defaultLanguage` (`en-US`, the language of `dump.json`), `openapi`
  (`version`, `sha256` of the canonical document, `source`), `languages`. `agamaVersion` is not
  written (no API reports it). If `meta.json` is missing, `assemble` synthesizes it from file names.
- Datasets are committed to git (≈2.5 MB each, ≈0.3 MB compressed); no Git LFS. Revisit around
  ~100 MB total.

## 6. Service Worker (`demo/sw/`, bundled to `sw.js`)

### 6.1 Scope and lifecycle

- Registered by `boot.js` as `sw.js?v=<build id>` (relative URL). **`sw.js` lives in the site root
  next to `index.html`**, not in `demo/`: a worker's maximum scope is its own directory.
- `install` → `skipWaiting()`, `activate` → `clients.claim()`; first visit is controlled without a
  second visit. A `{type: "claim"}` message calls `clients.claim()` (recovery after Shift+F5).
- Handles only same-origin requests with path under `/api/`. Everything else (JS, CSS, data files)
  goes to the network.
- The build id comes from the worker URL and is appended to data file requests, so re-recorded
  data never comes from a stale HTTP cache.
- **The SW is stateless in memory** (browsers stop idle workers). State is persisted in IndexedDB
  (hand-written key/value helper, `idb.ts`); loaded dump files are cached in a memory map and
  re-fetched after a restart.

### 6.2 Routing (`routing.ts`)

Pure function `handleRequest(request, deps, transformers)`; everything with side effects (state,
data loading, messages, logging) is injected via `deps`, `sw.ts` provides the real ones. `sw.ts` and
`idb.ts` are the only parts not unit-tested. First match wins; matching uses method + pathname.

| Request | Response |
|---|---|
| `GET /api/auth` | 200 empty (always logged in) |
| `POST /api/auth` | 200 `{"token":"demo"}`; `DELETE /api/auth` 200 |
| `POST /api/action` with `configureL10n.locale` | stateful, §6.3; 200 empty |
| `POST /api/action` anything else, any other `POST/PUT/PATCH/DELETE` under `/api/` | ignored: 200 empty, header `X-Agama-Demo: ignored`, message `{type:"ignored", method, path}` to clients (toast) |
| `GET /api/private/solve_storage_model?model=<json>` | 200, **echoes the `model`** (no solving; verified that the storage edit dialogs work with it) |
| `GET /api/private/download_logs`, `list_logs` | 404 problem-details |
| `POST /api/private/password_check` | 200 `{}` (UI shows no warning), **not** reported as ignored |
| `GET` path in dump | 200 JSON; lookup: current language file, then `dump.json` |
| `GET` recorded as `null` | 404 |
| `GET` unknown | 404 + `console.warn` naming the path |
| `HEAD` | like `GET`; other unknown methods 405 |

Details:
- Lookup key = exact path without query and trailing slash (same normalization as the dumper:
  `apiPath.replace(/\/$/, "")`). `/api/licenses/<id>` is stored under its concrete path.
- A `configureL10n` with an unavailable language, only a keymap, or empty is *ignored* (toast, no
  change). Languages match the dataset's **exactly** (`de_AT` ≠ `de-DE`); the closest-language
  fallback is used only for the browser-language default. `keymap` and time zone are ignored too.
- **Response transformers** `(request, response, state) => response` run after lookup (`transformers.ts`).
  Current one: `/api/config` and `/api/extended_config` (language-independent, recorded in one
  language) get `l10n.locale` replaced by the current locale. This is also the hook for a future
  simulated installation.
- Failures to load data → 503 problem-details naming the file (+ `console.error`), not cached, so the
  next request retries; the UI shows its normal error handling.
- No artificial latency (a constant is reserved).

### 6.3 State and language

Persisted state: `{ dataset, locale (e.g. "de_DE.UTF-8"), chosen }`.

- **Default = browser language**, computed on the fly from `self.navigator.languages` while `chosen`
  is false (so the first `/api/system` is already right, there is no race with the page, and a
  later browser-language change is picked up). Matching mirrors the UI's `findSupportedLanguage()`
  (`context/installerL10n.tsx`): full tag, then language part (`pt-PT`→`pt-BR`, `zh`→`zh-CN`) over
  `meta.json` languages; fallback `en-US`; `de-DE` → `de_DE.UTF-8`.
- **Nothing is written to IndexedDB until the user explicitly chooses a language** (privacy rule,
  §11).
- State survives reloads (like a real server); cleared by clearing site data. The SW also accepts
  `{type:"set-language"}`, `get-state` and `reset` messages (only `get-state` is used now).
- On a language change the SW sets `chosen: true`, persists, and posts `language-changed`; `boot.js`
  makes the fake WebSocket emit, in order, `SystemChanged`, `ProposalChanged`, `IssuesChanged`
  (each `scope: "l10n"`) so react-query refetches everything. The UI re-keys on language change and
  loads `po-*.js` itself.

### 6.4 Data loading

`demo/data/index.json` (written by `assemble`) is an array of the datasets' `meta.json`; the first
is the default. The SW fetches `demo/data/<dataset>/dump.json` and `dump-<lang>.json` lazily
(≈25 kB gz each), only the needed language.

## 7. Page side (`boot.ts` → `boot.js`)

A classic (non-module) IIFE inserted as the first element of `<head>`; it runs synchronously before
Agama's deferred module script. This is the only way to replace `WebSocket` before the bundle
runs, and it avoids touching Agama's `<script type="module">` tag, the part of `index.html` most
likely to change.

### 7.1 Startup order

1. Install the WebSocket shim (`boot.js`).
2. Ensure the SW controls the page:
   - Controlled by the worker of **this build** (`controller.scriptURL` = `sw.js?v=<build>`):
     continue.
   - Uncontrolled, or controlled by a worker of **another build** (first visit after a new
     deployment): show a "Preparing the demo…" cover, register the worker, hold back all `/api/`
     `fetch`/XHR requests (never answered, otherwise they hit the host), and **reload once** on
     `controllerchange`. A reload is needed because Agama may already have loaded stale data and does
     not ask again. The session flag `agama-demo-reloaded` prevents a loop (afterwards the page
     continues even under an old worker). A `controllerchange` under an already-controlled page is
     ignored (no reload mid-session).
   - Shift+F5 bypasses the worker: the worker is registered but not controlling, so `boot.js` sends
     `{type:"claim"}`, which triggers the same `controllerchange`.
   - No Service Worker support (Firefox private mode, non-localhost `http://`): an error page; no
     fallback.
3. Load `ui.js`/`ui.css` (same directory and `?v=`) once the SW controls the page.
4. Forward SW messages: `language-changed` → fake WS events; `ignored` → toast.

The cover and error page are rendered by `boot.js` itself with inline styles.

### 7.3 Fake WebSocket

Replaces `window.WebSocket` with a class implementing what Agama uses (`onopen/onmessage/onclose/onerror`,
`readyState`, `send`, `close`, `binaryType`, `addEventListener`, state constants).

- `…/api/ws`: becomes `OPEN` asynchronously and calls `onopen`; sends nothing (the real server does not
  send `ClientConnected` either); `send()` is a no-op. Instances are kept in a list so events can
  be pushed to all of them.
- `…/api/terminal/ws`: opens and writes one binary message "The terminal is not available in the
  online demo."
- Any other URL: delegated to the original `WebSocket`.

### 7.4 Welcome dialog, badge, toast (`demo/ui/`)

- Own React root `#agama-demo-root` appended to `<body>`, independent of Agama's `#root`/router/state.
- Welcome `Modal`: what this is, limitations, link to Agama, one-sentence **privacy note**, **Continue**.
  Shown once per browser *session* (`sessionStorage`). No language selector (the Agama UI behind it
  is already in the browser's language; users change it in Agama). Collapsed **Details**: build date,
  demo version (short hash + date of HEAD of this repo, ", modified" if dirty; the untracked Agama
  checkout is ignored), Agama version (`git describe`, commit date), data version (short hash + date of the last commit
  touching the dataset, ", modified" if dirty), read from `demo/about.json` (written by `assemble`,
  fetched uncached, deliberately **not** part of the build id); omitted if unavailable.
- Badge: fixed `Label` "Demo – read-only" in the bottom-left (`z-index` 400); click re-opens the dialog.
- Toast: `AlertGroup isToast` + `Alert`: "This is a demo, the change was not saved." ~5 s, at most once
  per 10 s, with a **Do not show again** link (session flag). Never shown for language changes.
  Triggered by the SW's `ignored` message. Logic without React is in `ui/logic.ts` (unit-tested).
- Texts in `demo/messages/<lang>.json` for English and all data languages, picked from the browser
  languages (region ignored except `pt-BR`, `zh-CN`/`zh-TW` by script/region). Follows the
  current Agama language via `get-state` and `language-changed`. A test enforces identical keys in all catalogs. **Translations are not
  professionally reviewed.**

## 8. Patching Agama

- Exactly one patch: `src/patches/index-html.ts` inserts
  `<script src="demo/boot.js?v=__AGAMA_DEMO_BUILD__"></script>` right after the first
  `/<head(\s[^>]*)?>/i` of the **built** `dist/index.html` (copy in the site only; `assemble` replaces
  the placeholder with the build id).
- Anchored on structure, not text or line numbers.
- Applied **in memory first**; the output is written only if all patches succeed. Failure prints file,
  patch id and expected anchor and exits 1. A build that already contains the demo script is an error.
- Adding a patch = one module in `src/patches/` + listing it in `index.ts` (the only registry).
  `Patch = { file, id, describe, apply(content) }`.
- Assemble also deletes stale pre-compressed variants (`*.gz`, `*.br`) of patched files.

## 9. CLI and build

| Command | Purpose |
|---|---|
| `check [--web]` | Dry run: all patches apply to `<web>/dist`; type-checks the `ui` code against the checkout's React/PatternFly. Run it against a new Agama release. |
| `validate [<openapi>] [--web] [--data…] [--strict] [--json] [--max-errors]` | Are recordings still compatible with the OpenAPI document (§9.1) |
| `build-demo [--watch]` | Bundle demo code only |
| `assemble [--web] [--data…] [--out]` | Bundle, copy `dist/`, patch, write `sw.js` (site root), `demo/{boot.js,ui.js,ui.css,about.json}`, `demo/data/<dataset>/`, `demo/data/index.json`; computes the build id (hash of demo bundles + patched files + data). Refuses to replace a directory lacking the `.agama-demo-site` marker (unless empty). |
| `serve` | Minimal static server for local testing |

Deployment: HTTPS or `localhost` required (SW). Site root and sub-path both work. GitHub Actions
(`.github/workflows/test.yml`) builds Agama, runs checks/tests/e2e and publishes `site/` to GitHub
Pages on `main`.

### 9.1 `validate`

Offline; exit 0 ok, 1 incompatible (re-record needed), 2 usage/IO error.

- Input: **one OpenAPI file** generated from the same checkout: `(cd agama/rust && cargo xtask
  openapi)`, use the monolithic **`openapi-full.json`**. Default
  `<web>/../rust/out/openapi-full.json`. URLs/directories are not supported by `validate` (the
  dumper's `--api` does support them). The file is not regenerated; a `stale` warning is printed if
  it is older than the checkout's HEAD commit.
- Checks are independent small functions returning findings with a severity:

  | # | Check | Sev. |
  |---|---|---|
  | V1 | Every recorded path has a `get` operation (templates matched, `/api/licenses/gpl-2.0` ↔ `{id}`) | error |
  | V2 | Body validates against the 200 `application/json` schema (Ajv 2020-12, non-strict, formats not validated; whole document added as one schema so `$ref`s resolve). `additionalProperties: false` makes removed/renamed/new required properties and type changes detectable. `null` recordings skipped. | error |
  | V3 | `x-agama-translated` flag consistent with the file (`dump.json` vs language files) | error |
  | V4 | All language files have the same path set; `meta.json.languages` equals the files present | error |
  | V5 | Demo-code assumptions ("contract") hold: declared next to the dependent code in `demo/sw/contract.ts` (auth endpoints, `configureL10n` string `locale`, `System.l10n.locale`, config endpoints) and `contract` in `src/idle.ts` (status has `progresses`, `tasks`). `{description, check(openapi)}`; `validate` bundles `contract.ts` with esbuild. **Adding an SW feature = adding its assumption in the same change.** | error |
  | V6 | A `get` operation exists that is neither recorded nor deliberately skipped by the dumper (`/api/auth`, templates without a value provider) | error |
  | V7 | `meta.json.openapi.sha256` differs from the document (non-breaking if V1–V5 pass; re-record advisable). Skipped if no hash. | warning |
  | V8 | Recorded private endpoints not in OpenAPI are listed as "not verifiable" | info |

- `DOCUMENT_FIXES` (in `validate.ts`): corrections applied to a copy of the OpenAPI document before
  validating, reported as `fix`, auto-inactive when Agama fixes the bug. Currently one: the document
  says `SystemInfo.storage` is `StorageProposal` while the server returns `StorageSystemInfo`
  (generator bug in `link_subsystem_schemas.rs`: the proposal branch is tested first and also matches
  the system info). **Not yet reported upstream.**
- Not covered: private endpoints, WebSocket events, UI behavior, changed semantics with unchanged types,
  new *optional* properties (only via V7).

## 10. Extension points (not implemented)

- **Several datasets**: already prepared (one directory + `meta.json` per dataset, `demo/data/<id>/`,
  `dataset` in SW state and in every data URL, `assemble --data` accepting several, `index.json`).
  To add: a selector reading `index.json`, `{type:"set-dataset"}` to the SW, refresh events as for a
  language change (plus `StageChanged`/`ConfigChanged`), and a page reload if the product differs.
- **Simulated installation**: the transformers (§6.2) can already alter responses by state; the fake
  WebSocket is the one place for event injection; the state object can carry a progress cursor. A
  recording would be a timeline `[{t, event, responses}]` from an extended dumper (WS client + periodic
  GET of `/api/status`, `/api/proposal`); `POST /api/action {install: null}` (currently ignored)
  would start it.
- **Remembering more settings** (keymap, time zone): same mechanism as `locale` plus one more state field
  and transformer.

## 11. Privacy and browser storage

Stored in the browser:

| Data | Storage | Written by |
|---|---|---|
| SW registration, script, loaded data (HTTP cache) | browser | demo |
| `locale`, `chosen: true` (only after an explicit choice) | IndexedDB | SW |
| "welcome shown", toast "do not show again", `agama-demo-reloaded` | `sessionStorage` | demo UI, `boot.js` |
| `agm-color-scheme`, `agm-contrast`, `agm-product-id`, `use-persisted-state` keys | `localStorage` | unmodified Agama UI |

Rules:

1. No tracking, analytics, third-party requests (no CDN fonts/scripts/embeds), cookies or identifiers.
   All requests stay on the same origin.
2. Nothing is persisted before the user acts (the browser-language default is computed, not stored).
3. The welcome dialog contains the one-sentence privacy note, in the dialog's language.
4. Relaxing rule 1 (analytics, error reporting, embeds) requires a consent mechanism first and
   the owner's sign-off.
5. The web host's access logs (IP addresses) are outside this tool; the owner checks the host.

## 12. Testing

- Unit (`npm test`, `node:test` via `tsx`): patch framework; SW routing (hit, `null`→404, miss,
  ignored mutations, language change, browser-language default only while `chosen` is false,
  matching of `pt-PT`/`zh`/`en-GB`/unknown); `validate` (every check V1–V8, exit codes, unresolvable
  `$ref`, stale warning, and against the real `./dump` + `agama/rust/out/openapi-full.json` when
  present); dumper (private endpoint table, normalization consistency/determinism/idempotency,
  canonical key order); UI logic; message catalog key parity.
- Browser (`npm run test:e2e`, `test/e2e/`): `playwright-core` with the **system Chromium**
  (`/usr/bin/chromium` or `CHROMIUM`); skipped if the site or browser is missing. Tests serve `site/`
  like a static host (root and sub-path) and fail on any `/api` request reaching the server. Covered:
  first visit (cover → reload → welcome), deep link on first visit, first rendering in the browser
  language, language change without reload and kept after reload, every sidebar page with no console
  errors (except intended 404s) including storage dialogs using `solve_storage_model`, ignored changes
  and toast rules, terminal message, hard reload and cleared site data recovery, new deployment replacing an
  old one without a reload loop, privacy rules (§11: no cookies, no early language record, known
  storage keys only, no foreign origin).
- Chromium in a container (handled by `test/e2e/helpers.ts`): start with `--no-sandbox
  --disable-dev-shm-usage --disable-gpu --ozone-platform=headless`, **without `DISPLAY`**, and provide
  a font through a fontconfig file (with no fonts it crashes on `text-wrap: balance`). A quick Agama
  build for tests: `ESLINT=0 STYLELINT=0 NODE_ENV=production npm run build` (≈20 s).
- Manual only: Firefox and Safari are **untested** (the code uses only standard APIs: Service Worker,
  IndexedDB, `MessageChannel`).

## 13. Adapting to a new Agama release

See the README checklist. Things most likely to break, in order: the `<head>` anchor (`check`),
PatternFly API used by `demo/ui` (`check`), changed API shapes (`validate`), a new private endpoint
or new UI-used endpoint (not detectable: watch `agama/web/src/api` and `queries/`), new WebSocket
event types or scopes, a changed `isConnected`/WS handling in `client/ws.ts`, and the `configureL10n`
contract (V5).

## 14. Known open items

- Regenerate the OpenAPI document with a Rust toolchain (not installed in the dev container; the existing
  `rust/out/` is older than the checkout, so `validate` warns) and re-record if `validate` asks.
- Report the OpenAPI generator bug (§9.1) to Agama.
- Test Firefox and Safari.
- Native-speaker review of the demo UI translations.
- Ideas of §10.

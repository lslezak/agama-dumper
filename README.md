# Agama web UI demo

[![CI Tests](https://github.com/lslezak/agama-dumper/actions/workflows/test.yml/badge.svg)](https://github.com/lslezak/agama-dumper/actions/workflows/test.yml)

An online, **read-only demo of the [Agama](https://github.com/agama-project/agama) web UI**. The
visitor opens a static web page, sees the real, unmodified Agama web interface and can click around.
There is no Agama backend and no VM: a Service Worker answers the requests of the web UI with
responses which were recorded from a real Agama installer.

This repository contains

- **`agama-dumper`**: records the REST API responses of a running Agama (also in all UI languages),
- **`agama-demo`**: builds the demo, patches the built Agama web UI and assembles the static
  site, and checks that the recorded data still fits the Agama version,
- the demo code which runs in the browser (`demo/`),
- the recorded data (`dump/`).

The design and the decisions are described in [SPECIFICATION.md](SPECIFICATION.md).

## What the visitor gets

- The Agama UI with the recorded data, in the language of the browser (changeable in Agama's own
  language settings, no reload needed).
- A welcome dialog (once per browser session) which explains the demo and its limits, and a small
  "Demo – read-only" label which opens it again.
- The texts of the demo (welcome dialog, messages) follow the language of the Agama UI (at first the
  language of the browser), in all the languages of Agama (`demo/messages/`, machine made translations, they need a review).
- The welcome dialog has an expandable "Details" section with the build date, the Agama version
  and the version (commit date and hash) of the recorded data.
- Changes are not saved: the requests which would change something are ignored and a short message
  says so ("Do not show again" is remembered for the session). The language is the only setting
  which can be changed. No installation can be started, the terminal is not available.

## How it works

```
 agama/web (the Agama checkout)
 ────────────────────────────
 npm run build  (Agama's own, unchanged)
        │
        ▼
 dist/ + demo code + recorded data = site/
        │   (assemble patches the copy of dist/index.html:
        │    one <script> tag, the Agama sources are not touched)
        │
        │ served as static files
        ▼
 the visitor's browser
 ──────────────────────
 index.html ─► demo/boot.js
                  │ fake WebSocket, registers the worker,
                  │ loads the demo UI (welcome dialog …)
 Agama web UI ────┤ fetch /api/*
                  ▼
                sw.js ─► demo/data/<dataset>/dump*.json
```

Only one line of the built `index.html` is patched, in the copy in `site/`: the Agama sources and
its `dist/` are not modified, so nothing can be committed by accident. The web UI itself is not
changed: the Service Worker (`sw.js`) answers the `/api/` requests, a small script (`boot.js`)
replaces the WebSocket, which workers cannot intercept, by a fake one.

## Requirements

- Node.js 22 or newer
- a checkout of Agama in `./agama` (or any directory, see `--web`) with the web UI dependencies
  installed (`cd agama/web && npm ci`). The version of the checkout is the version of the demo.
  The demo UI uses the React and PatternFly packages from that checkout.
- to record data: a running Agama installer (e.g. in a VM, see `agama-vm` and
  `agama-iso-dumper`; the VM needs `qemu-kvm` and `isoinfo` or `xorriso`)
- to generate the OpenAPI document for the validation: a Rust toolchain
- to run the browser tests: a Chromium (no browser is downloaded)

```shell
npm ci
```

## Build and run the demo

```shell
(cd agama/web && NODE_ENV=production npm run build)    # the normal build of the Agama web UI
npm run demo -- assemble                               # patches the build, creates ./site
npm run demo -- serve                                  # a simple static web server, or use any other
```

Open <http://localhost:8080/>. The Service Workers need `localhost` or HTTPS.

Notes:

- `NODE_ENV=production npm run build` also runs the linters of Agama, which fail the build on
  warnings. For a quick build of the demo `ESLINT=0 STYLELINT=0` skips them (about 20 s).
- `assemble` refuses to replace a directory which it did not create (it marks its output with the file
  `.agama-demo-site`).
- `npm run demo -- build-demo --watch` rebuilds only the demo code while developing it.

## Recording the data

The recorded data is in `dump/<dataset>/` (one directory is one dataset, the demo uses `dump/tumbleweed`
by default). To record it, start Agama, select a product (the storage and software pages need it)
and run

```shell
npm start -- --url https://agama.local --password <root password> --api agama/rust/out/openapi-full.json
```

Options: `--output <dir>` (default `dump/tumbleweed`), `--id`, `--title`, `--api` (an OpenAPI file, a
directory or an URL; paths are discovered from it), `--debug`.

What the dumper does:

- downloads all the `GET` endpoints of the OpenAPI document and the private endpoints the web UI
  needs (`src/private-endpoints.ts`), and the translated ones once for every language (it changes the
  language of the installer and restores it at the end),
- **waits until Agama is idle** before recording (changing the language makes it recalculate things),
- **normalizes machine specific values** (CPU, MAC and IP addresses, disk names, storage IDs), so the
  data does not identify the recording machine and recording again gives the same files,
- writes **canonical JSON** (sorted keys), so the diffs in git show only real changes, and `meta.json`.

The data is committed to git. Review it before publishing, it goes to a public web page.

### Recording from an ISO image

`agama-iso-dumper` does all the steps above for an Agama ISO image: it starts the ISO in a VM (see
`agama-vm`), waits until the web server answers, selects the product, sets the root password of the
installation to `agama` and runs the dumper. The VM is stopped at the end.

```shell
npx tsx src/agama-iso-dumper.ts --iso agama.iso --product Tumbleweed --output dump/tumbleweed
```

Options: `--iso <iso>`, `--output <dir>` and `--product <id>` (the product ID, e.g. `Tumbleweed`) are
required; `--api` and `--debug` are passed to the dumper; `--pause` waits for a key press before the
dump starts and after it finishes (before the VM is stopped), so the VM can be inspected.

The login password of the VM is random. It is printed to the console together with the URLs, so
the running Agama can be used for debugging (e.g. with `--pause`). It needs `qemu-kvm` and `isoinfo`
or `xorriso`, see the requirements.

## Is the recorded data still valid?

```shell
(cd agama/rust && cargo xtask openapi)   # the OpenAPI document of the checkout
npm run demo -- validate
```

`validate` checks the recorded data against the OpenAPI document and tells whether it has to be
recorded again (exit code 1) after the backend changed. It also checks the assumptions of the demo
code and of the dumper about the API (`demo/sw/contract.ts`, `src/idle.ts`). Exit code 2 means that
it could not validate (a missing file, ...). See `--help` and section 9.1 of the specification.

Limits: only what the OpenAPI document describes is checked. The private endpoints, the WebSocket
events and the behaviour of the UI are not in it, so a change there is not detected. The shape of the
data is checked, not its meaning, and new optional properties are not an error (they only change the
hash of the document, which is a warning). The OpenAPI document of Agama has a known mistake which
`validate` corrects (and reports) before validating, see `DOCUMENT_FIXES` in `src/validate.ts`.

## Adapting to a new Agama version

1. Update the Agama checkout and install its dependencies (`cd agama/web && npm ci`).
2. Build the Agama web UI, then `npm run demo -- check`: the patch still applies to the build and
   the demo UI still fits the React and PatternFly of that version. If not, the message tells which
   patch or component needs a change (a patch is one small module in `src/patches/`, the PatternFly
   components are listed in `demo/ui/patternfly.ts`).
3. Generate the OpenAPI document and run `npm run demo -- validate`. If the data is not compatible,
   record it again.
4. Build, assemble, run the tests.

## Tests

```shell
npm run check       # the type checks (the demo UI is checked against the Agama checkout)
npm test            # unit tests
npm run test:e2e    # browser tests of the assembled ./site with the system Chromium
```

GitHub Actions (`.github/workflows/test.yml`) runs everything for every commit and pull request in
one job: it clones Agama (the `master` branch, not pinned), builds its web UI, runs the type checks
and the unit tests, assembles the site and runs the browser tests with the Chrome of the runner.

The browser tests need the site built (see above). They use `/usr/bin/chromium` or the binary in the
`CHROMIUM` environment variable. A Chromium in a container has no display and often no fonts, the
helper in `test/e2e/helpers.ts` takes care of that.

## Deployment

`site/` is a static site: copy it to any web host with HTTPS (or serve it from `localhost`). It works
in a sub-path of the host as well. The host must not serve anything of its own under `/api/` of the
same origin. A new deployment replaces the old one in the browsers which visited it: the build id
changes the URLs of the worker and of the data.

## Privacy

The demo has no analytics and makes no request to any other server. It stores in the browser only the
language the visitor selected (IndexedDB), a few flags for the browser session (the welcome dialog
was shown, "do not show again") and the display preferences which Agama itself keeps. Nothing is
stored before the visitor selects something and no cookies are used. See section 11.1 of the
specification for the details and for what has to be decided before adding anything else. The web
host sees the addresses of the visitors in its logs, which is outside of this project.

## Project layout

| Path | |
|------|-|
| `src/agama-dumper.ts` | the dumper; `normalize.ts`, `canonical.ts`, `idle.ts`, `openapi.ts` are its parts |
| `src/agama-demo.ts` | the `agama-demo` commands; `patching.ts`, `patches/`, `assemble.ts`, `validate.ts` |
| `src/agama-vm.ts` | starts an Agama ISO in a VM (for recording) |
| `src/agama-iso-dumper.ts` | starts an ISO in a VM, selects a product and runs the dumper |
| `demo/boot.ts`, `demo/boot/` | the script in the `<head>`: fake WebSocket, worker registration |
| `demo/sw/` | the Service Worker: routing (`routing.ts`) is a pure function, the rest is glue |
| `demo/ui/`, `demo/messages/` | the welcome dialog, the label and the messages (React, PatternFly) |
| `dump/` | the recorded datasets |
| `test/`, `test/e2e/` | unit tests and browser tests |

## License

GPL-2.0, see [LICENSE](LICENSE). Agama itself has its own license, check it before publishing a site which
contains its build.

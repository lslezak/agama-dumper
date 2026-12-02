# Agama online web UI demo

[![CI Tests](https://github.com/lslezak/agama-dumper/actions/workflows/test.yml/badge.svg)](https://github.com/lslezak/agama-dumper/actions/workflows/test.yml)

This is an online read-only demo of the [Agama](https://github.com/agama-project/agama) web UI. The
users can try using the Agame web interface and can click around even without running a real
installation.

There is no Agama backend and no VM, a Service Worker answers the requests of the web
UI with responses which were recorded from a real Agama installer.

The design and the decisions are described in [SPECIFICATION.md](SPECIFICATION.md).

## Content of the demo page

- A full production build of the Agama UI, there is no change in the Agama web UI, runs exactly the
  same code as in real installation.
- Pre-recorded data from a real installation which is used instead of contacting any real machine,
- A welcome dialog (displayed once per browser session) which explains the demo and its limits. The
  welcome dialog is displayed using the same language selected in the Agama web UI.
- A small "Agama online demo" label displayed in the left bottom corner which indicates running in
  demo mode.
- Any changes in the Agama web UI are not saved. All change requests are ignored and a short
  notification is displayd to inform the user. The "Do not show again" option is remembered for only
  for the current session.
- The UI language is the only setting which can be changed by user.
- Installation cannot be started, the terminal is not available.

## How it works

```
 agama/web (the Agama checkout)
 ────────────────────────────
 npm run build (standard Agama build, no change)
        │
        ▼
 Agama dist/ + demo code + recorded data => site/
        │   (a single <script> tag is injected into the copy of dist/index.html
        │    from Agama, the other Agama files are not touched)
        │
        │ served as static files
        ▼
 the visitor's browser
 ──────────────────────
 index.html ─► demo/boot.js
                  │ fake WebSocket, registers the worker,
                  │ loads the demo UI (welcome dialog …)
                  │
 Agama web UI ────┤ calls fetch /api/* get data from backend
                  ▼
                sw.js ─► demo/data/<dataset>/dump*.json
              (the service worker intercepts the request
               and sends a pre-recorder response)
```

Only one line of the built `index.html` is patched, in the copy in `site/`. The Agama sources and
its `dist/` are not modified. The web UI itself is not changed, the Service Worker (`sw.js`) answers
the `/api/` requests with pre-recorded responses. A small script (`boot.js`) replaces the WebSocket
by a fake one because workers cannot intercept real WebSocket calls and messages.

## Requirements

- Node.js 22 or newer
- A full Git checkout of Agama in `./agama` (or use `--web` options to specify its location) with
  the web UI dependencies installed (`cd agama/web && npm ci`). The version of the checkout is the
  version of the demo. The demo UI uses the React and PatternFly packages from that checkout.
- To record data: a running Agama installer (e.g. in a VM, see `agama-vm` and
  `agama-iso-dumper`; the VM needs `qemu-kvm` and `isoinfo` or `xorriso`)
- To generate the OpenAPI document for the validation from the Agama sources: a Rust toolchain
- To run the browser tests: a Chromium browser

## Build and run the demo

```shell
npm ci
(cd agama/web && NODE_ENV=production npm run build)    # a standard production build of the Agama web UI
npm run demo -- assemble                               # patches the build, creates ./site
npm run demo -- serve                                  # a simple static web server, or use any other
```

Then open <http://localhost:8080/>.

(The Service Workers need `localhost` or HTTPS origin so the locally runing demo cannot be accessed
from outside.)

Notes:

- `NODE_ENV=production npm run build` also runs the linters of Agama, which fail the build on
  warnings. For a quick build of the demo `ESLINT=0 STYLELINT=0` skips them (about 20 s).
- `assemble` refuses to replace a directory which it did not create (it marks its output with the file
  `.agama-demo-site`).
- `npm run demo -- build-demo --watch` rebuilds only the demo code while developing it.

## Recording the data

The recorded data is stored in `dump/<dataset>/` (one directory is one dataset, the demo uses
`dump/tumbleweed` by default). It should be possible to 

To record it, start Agama, select a product (the storage and software
pages need it) and run

```shell
npm start -- --url https://agama.local --password <root password> --api agama/rust/out/openapi-full.json
```

Options: `--output <dir>` (default `dump/tumbleweed`), `--id`, `--title`, `--api` (an OpenAPI file, a
directory or an URL; paths are discovered from it), `--debug`.

What the dumper does:

- downloads all the `GET` endpoints of the OpenAPI document and the private endpoints the web UI
  needs (`src/private-endpoints.ts`), and the translated ones once for every language (it changes the
  language of the installer and restores it at the end),
- waits until Agama is idle before recording (changing the language makes it recalculate things),
- sanitize machine specific values (CPU, MAC and IP addresses, disk names, storage IDs), so the
  data does not identify the recording machine and recording again gives the same files,
  the registration code, when present, is sanitized too,
- writes canonical JSON (sorted keys), so the diffs in git show only real changes

The data is committed to git. Review it before publishing, it goes to a public web page.

### Recording from an ISO image

`agama-iso-dumper` does all the steps above for an Agama ISO image: it starts the ISO in a VM (see
`agama-vm`), waits until the web server answers, selects the product, sets the root password of the
installation to `agama` and runs the dumper. The VM is stopped at the end.

 It needs `qemu-kvm` and `isoinfo` or `xorriso`, see the requirements.

```shell
npx tsx src/agama-iso-dumper.ts --iso agama.iso --product Tumbleweed --output dump/tumbleweed
```

You can use `--pause` option which waits for a key press before the dump starts and after it
finishes (before the VM is stopped), so the VM can be inspected.

## Validating the recorded data

```shell
(cd agama/rust && cargo xtask openapi)   # get the OpenAPI specification for this checkout
npm run demo -- validate
```

`validate` checks the recorded data against the OpenAPI document and tells whether it has to be
recorded again (exit code 1) after the backend changed. Exit code 2 means that it could not validate
(a missing file, ...).

Limits: only what the OpenAPI document describes is checked. The private endpoints, the WebSocket
events and the behaviour of the UI are not described there, so a change there is not detected.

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

## GitHub Actions

GitHub Actions (`.github/workflows/test.yml`) runs all tests for every commit and pull request in
one job: it clones Agama, builds its web UI, runs the type checks and the unit tests, assembles the
site and runs the browser tests with the Chrome of the runner.

On the `main` branch the tested site is then deployed to GitHub Pages.

The browser tests need the site built (see above). They use `/usr/bin/chromium` or the binary in the
`CHROMIUM` environment variable. A Chromium in a container has no display and often no fonts, the
helper in `test/e2e/helpers.ts` takes care of that.

## Deployment

The built `site/` is a static site: copy it to any web host with HTTPS (or serve it from
`localhost`). It works in a sub-path of the host as well. The host must not serve anything of its
own under `/api/` of the same origin. A new deployment replaces the old one in the browsers which
visited it: the build id changes the URLs of the worker and of the data.

## Privacy and security

The demo has no analytics and makes no request to any other server. It stores in the browser only the
language the visitor selected (IndexedDB), a few flags for the browser session (the welcome dialog
was shown, "do not show again") and the display preferences which Agama itself keeps. Nothing is
stored before the visitor selects something and no cookies are used.

## Project layout

| Path                         |                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `src/agama-dumper.ts`        | the dumper; `normalize.ts`, `canonical.ts`, `idle.ts`, `openapi.ts` are its parts  |
| `src/agama-demo.ts`          | the `agama-demo` commands; `patching.ts`, `patches/`, `assemble.ts`, `validate.ts` |
| `src/agama-vm.ts`            | starts an Agama ISO in a VM (for recording)                                        |
| `src/agama-iso-dumper.ts`    | starts an ISO in a VM, selects a product and runs the dumper                       |
| `demo/boot.ts`, `demo/boot/` | the script in the `<head>`: fake WebSocket, worker registration                    |
| `demo/sw/`                   | the Service Worker: routing (`routing.ts`) is a pure function, the rest is glue    |
| `demo/ui/`, `demo/messages/` | the welcome dialog, the label and the messages (React, PatternFly)                 |
| `dump/`                      | the recorded datasets                                                              |
| `test/`, `test/e2e/`         | unit tests and browser tests                                                       |

## License

GPL-2.0, see [LICENSE](LICENSE).

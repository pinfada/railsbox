# How railsbox works

railsbox runs a whole Rails application — the server, the database, the cache —
**inside the visitor's browser**. There is no Rails server anywhere: the page
downloads a small simulated Linux computer, already switched on, with the
application running in it. Everything the visitor does stays in their browser.

This page explains the principle first, assuming nothing. The detail comes
afterwards, under [Going further](#going-further). For the code map, see
[architecture.md](architecture.md).

*Back to the [README](../README.en.md).*

---

## What happens when you open a sandbox

1. **The landing page loads.** It is a plain static page served by GitHub
   Pages, called the *shell*. It checks that the browser is suitable and
   installs a *Service Worker*, a script that can intercept the page's
   requests. The page may reload itself once or twice at this point: that is
   normal.
2. **It downloads the simulated computer.** Three things: a Linux disk shared
   by all sandboxes (the *base*), a disk holding the application, and a
   *snapshot*, a picture of the memory of a machine that has already booted. A
   returning visitor finds them in their browser cache.
3. **The computer resumes where the picture was taken.** The
   [v86](https://github.com/copy/v86) emulator runs this PC in the tab. Thanks
   to the snapshot, Linux, the database and the Rails server (Puma) are already
   running: a full boot, much longer, is avoided. Expect 20 to 25 s for the
   reference demo.
4. **The application appears.** The shell opens it in a frame, under the
   `/app/` address.
5. **Every click makes a round trip inside the tab.** The Service Worker
   intercepts the request. The application's compiled files (stylesheets,
   scripts, images under `/app/assets/`) are served directly as ordinary
   files: that is most of a page's traffic. Everything else — the pages
   themselves, and active documents such as an SVG or HTML file — is passed to
   the simulated computer over a virtual serial cable, the *bridge*; Rails
   answers, and the response comes back the same way.

In short:

```
click in the application
   → Service Worker (in the browser)
   → serial bridge
   → simulated Linux: Rails + database
   → response, the same way back
```

No Rails server is involved: the computing is done by the visitor's machine.
See [Why this model](#why-this-model).

## Words to know

| Word | What it means |
| --- | --- |
| **Sandbox** | an application published with railsbox, ready to be tried by URL |
| **Shell** | the static page that starts the simulated computer and displays the application |
| **VM**, **v86** | the simulated computer (a 32-bit PC, "i386") and the emulator that runs it in the tab |
| **Base**, **rootfs** | the shared Linux disk, with Ruby and system tools, common to sandboxes |
| **Application disk** | the second disk, specific to one application: its code, its gems, its starting data |
| **Snapshot** | the picture of the memory of an already-booted VM, to avoid a cold boot |
| **Service Worker** | the browser script that intercepts the page's requests and routes them |
| **Serial bridge** | the virtual cable between the browser and the VM; the messages on it are `@RIB1` frames |
| **Artifacts** | the published files: disks, snapshot, kernel |
| **Part-file** | a piece of a disk, split so it can be downloaded on demand |

## Why this model

The idea behind railsbox: a full-stack application —
server, database, cache — stops being a *service you operate* and becomes a *file
you distribute*. Once built, running it costs nobody anything: **each visitor
brings their own server** — their CPU, their memory, their tab. The build runs in
the maintainer's GitHub Actions, the artifacts live on their GitHub Pages, the
shell is a static page: free, with no paid third-party dependency.

Three consequences that define the project:

- **Per-visitor isolation is a feature, not a limitation.** Everyone gets their
  own copy, and nobody can pollute anybody else's trial. The simulated machine
  has no network access: what the visitor types into it goes to no server,
  which simplifies GDPR compliance. Caveat: this is not an absolute guarantee.
  The application is displayed in the browser, and one of its scripts can
  still reach a third party through an image or a navigation; the exact limits
  are in [`SECURITY.md`](../SECURITY.md).
- **One browser, one sandbox.** The granularity is the browser, not the tab.
  If the visitor opens the same sandbox in a second tab, only one boots the
  machine: the second says so and offers to take over.
- **The defensible value is the recipe, not the engine.** v86 is open source and
  anyone can reuse it. What compounds is the build chain — the i386 traps already solved, the auto-detection, the base image library — the
  path from a GitHub URL to a sandbox that boots.

railsbox is validated against a real production application —
jiyufit (Rails 7.2.3, Ruby 3.3.10, PostgreSQL 15,
Redis, Sidekiq, Devise, Stripe, 70 initializers) — which renders its pages,
follows its links and handles its POSTs, and against a `rails new` demo
application (sqlite3 + importmap) built, published and booted automatically.

Architecture decisions and their measured limits are recorded in
[`docs/decisions/`](decisions/) (in French).

## The repositories

| Repository | Role |
| --- | --- |
| **railsbox** (this one) | the build chain, the shell, the workflows |
| [**railsbox-assets**](https://github.com/pinfada/railsbox-assets) | static hosting of the base rootfs images, versioned and immutable |
| [**railsbox-demo**](https://github.com/pinfada/railsbox-demo) | the demo application and its published sandbox |

**One origin per demo**: every sandbox lives on its own repository's domain, so
isolation between demos is the browser's, not a promise of ours (see
[ADR 0004](decisions/0004-topologie-de-distribution.md)).

---

## Going further

What follows is for anyone who wants to understand or change the mechanics.

### The full diagram

```
┌─────────────────────────── BROWSER ───────────────────────────────┐
│  APPLICATION IFRAME            HOST PAGE (main thread)            │
│  fetch("/app/gymhouses")       ├─ main.js: orchestration, logs    │
│        │                       ├─ vm/v86-vm.js: boot + bridge     │
│        ▼                       └─ env-drawer.js: repair panel     │
│  SERVICE WORKER (sw-proxy.js)          ▲                          │
│  ├─ intercepts /app/*                  │ MessageChannel           │
│  ├─ re-injects COOP/COEP               │ (renewed if it dies)     │
│  └─ rewrites absolute Locations ───────┘                          │
├───────────────────────── LINUX i386 VM (v86) ─────────────────────┤
│  ttyS0 ◄── REQ / BOD+ACK / FIN ─── @RIB1 frames ──► RSB/DAT/END   │
│    │                                                              │
│    ▼                                                              │
│  serial-bridge.py  ──HTTP──►  Puma 127.0.0.1:3000                 │
│  (daemon, survives an    (Rack::URLMap mounts the app under /app) │
│   application crash)          │                                   │
│                               ├─ PostgreSQL 15                    │
│                               └─ Redis                            │
└───────────────────────────────────────────────────────────────────┘
```

The `/app` prefix is preserved end to end: the Service Worker intercepts only it,
and the application generates it natively because `Rack::URLMap` mounts the app
underneath.

### Paths hardcoded at the domain root

Every application references a few files **at the domain root**, with no prefix:
`/favicon.ico`, `/site.webmanifest`, `/robots.txt`, sometimes a `/404.html` or a
data file. Those paths escape the proxy — they do not start with `/app` — and so
produced **silent 404s**.

The list of names to catch used to be hardcoded in the Service Worker. It could
not know a third-party application's own: anything missing from it stayed an
invisible hole. `tools/extract-assets.sh` extracts approved static resource
types from the root of the image's `public/` into `disks/appstatic/` and writes
the `railsbox-index.json` inventory next to them. Active documents such as
HTML, SVG and XML go through the VM under `/app/`. The Service Worker reads the
inventory once and uses it as its allowlist, falling back to the historical list
when the inventory is absent (sandbox built before it).

**What was rejected: proxying unknown root paths to the VM.** The site root is
the **shell's** space — `index.html`, `main.js`, `sw-proxy.js`, `disks/` — and,
on a project Pages, everything else the repository publishes. A proxied fallback
would have the proxy claim a namespace it does not own, would send the session
cookie on requests unrelated to the application, and would multiply round trips
over the **serial bridge**, which is slow — on requests that are precisely 404s. It would not even
work: those files are requested while the shell loads, **before** the VM has
booted; the fallback would answer 503 instead of 404. A slower hole, not a
plugged one.

The worker validates the name and checks the inventory. It serves approved
resources from `disks/appstatic/`. For a listed active document such as
`/icon.svg`, it applies the `/app/` checks and requests the file from the VM.
The shell keeps priority over its own files, including `main.js`.

### Artifact caching

GitHub Pages caps its responses at `Cache-Control: max-age=600` and is not
configurable. Yet our artifacts are **immutable by construction**: a published
base is never rewritten
([ADR 0004](decisions/0004-topologie-de-distribution.md)), and a part-file is
a frozen slice of a frozen disk
([ADR 0003](decisions/0003-artefacts-en-fichiers-parties.md)). Left alone, a
visitor returning the next day would re-download the ~32 MB of the first load
— and up to ~48 MB after browsing around — that they had already read.

Since the Service Worker already intercepts everything, it keeps an **application
cache in Cache Storage**, cache-first:

| Point | Choice |
| --- | --- |
| What is cached | the disk and snapshot parts, kernel and initrd named in the v86 configuration when a direct response declares them public or serves them without credentials with a positive `max-age` |
| What is not | a snapshot published as a single file (a sandbox built before the split), which the page caches in IndexedDB anyway (except for a private distribution, where nothing outlives the session); a disk read via `Range` requests, whose 206 responses Cache Storage rejects; any request carrying a `Range` header |
| Cache name | derived from the whole configuration, `builtAt` included. A configuration change switches to a fresh cache and deletes the old one. The rule came from application disk URLs being **stable across builds**; since [ADR 0007](decisions/0007-versionnement-des-artefacts-par-empreinte.md) they carry a content fingerprint, but it still protects sandboxes published before it. |
| Headers | **none are added.** Requests to Pages must stay "simple" in the CORS sense, otherwise they trigger a preflight the host cannot honour ([ADR 0001](decisions/0001-distribution-artefacts.md)). The request is replayed as is, the response returned as is. |
| Quota | `StorageManager.estimate` before writing, with a 10% margin; a write failure is logged once and has no effect — **the request always completes**, cache or no cache. |

The decision logic (which URLs, which cache name, which invalidation) is isolated
in `public/shared/artifact-cache.js` and tested without a browser. The fact that
a reload asks the network for nothing is verified in a real Chromium
(`tests/e2e/artifact-cache.e2e.spec.mjs`): the file is deleted from the server
between the two reads, and the second one still succeeds.

What this cache does not change: it lives in the demo's own origin, so **two
demos still do not share it** — the accepted cost of the "one origin per demo"
topology. It saves repeat visits by the same visitor to the same sandbox, not the
first one.

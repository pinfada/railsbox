# railsbox

*Version française → [README.md](README.md)*

[![Try with railsbox](https://pinfada.github.io/railsbox-demo/badge.svg)](https://pinfada.github.io/railsbox-demo/)

**Share your Rails app with a single URL.** Each visitor gets a temporary instance in their browser. GitHub Actions builds the app and GitHub Pages serves the files. There is no Rails server to maintain.

**[Try Railsbox](https://pinfada.github.io/railsbox-demo/)** · **[Explore 4 live Rails applications](docs/galerie.en.md)** · [Check my app’s compatibility](#get-started-in-5-minutes)

The demo’s interface is in French. Choose **Créer un billet** (“Create a post”), enter a title and some text, then select **Enregistrer** (“Save”). Allow several dozen seconds for the first visit.

**Before you start** — SQLite and PostgreSQL are supported. The demo has no outbound network access or WebSockets. Visitors can read the bundled files. [Review limitations](docs/compatibilite.en.md).

---

## I want to…

| I want to…                                     | Go to                                                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Try railsbox                                   | **[the demo](https://pinfada.github.io/railsbox-demo/)**                                                       |
| Publish my open-source application             | **[Get started in 5 minutes](#get-started-in-5-minutes)** below                                                |
| Publish from a private repository              | **[Private repository guide](docs/depot-prive.en.md)**                                                         |
| Check whether my application is compatible     | **[Compatibility](docs/compatibilite.en.md)**                                                                  |
| Configure PostgreSQL, seeds or assets          | **[Configuration](docs/configuration.en.md)**                                                                  |
| Understand the limits and the security model   | **[Threat model](SECURITY.md)**                                                                                |
| Know what loading costs                        | **[Performance](docs/performances.en.md)**                                                                     |
| Ask a question                                 | **[Discussions · Q&A](https://github.com/pinfada/railsbox/discussions/categories/q-a)**                        |
| Show my sandbox                                | **[Discussions · Show and tell](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell)**    |
| Contribute                                     | **[Contributing guide](CONTRIBUTING.en.md)**                                                                      |

---

## Get started in 5 minutes

### 1. Run the compatibility check

Start with a GitHub repository containing `Gemfile` and `Gemfile.lock` at its root. You need permission to add a workflow to the default branch and run GitHub Actions. For a nested app, set the same `app-path` in the diagnostic and both build calls.

1. Choose **Add file → Create new file** in your Rails repository and enter `.github/workflows/sandbox.yml`.
2. Copy the [complete template](docs/sandbox.yml) and commit it to the default branch. Compare any existing workflow before changing it.
3. Open **Actions → Railsbox → Run workflow** and leave both boxes unchecked. This reads project files without installing dependencies or publishing. The workflow’s labels and run summaries are in French; this guide gives each one with its translation.
4. Follow **Prochaine étape** (“Next step”) in the run summary. For example, Ruby `3.4.3` requires the `3.4` tag. Run the check again and keep that selection for subsequent runs. If no base matches, check [compatibility](docs/compatibilite.en.md) before changing the Gemfile.

<details>
<summary>Install from a terminal with Git and Node.js 22 or later</summary>

From the parent directory, replace `my-app` with your Rails repository name. The first Node command reads the project. The second creates a workflow only if the check passes and the file does not exist.

```sh
git clone --depth 1 https://github.com/pinfada/railsbox.git
node railsbox/tools/demarrer.mjs ./my-app
node railsbox/tools/demarrer.mjs ./my-app --installer
```

Append the recommended base, for example `--base 3.4`, to both Node commands if needed. Review the new file, commit it to the default branch and continue at step 3. The local installer expects Rails at the repository root.

</details>

### 2. Build and publish

| Run workflow selection | Expected result |
| --- | --- |
| Neither box | Read-only check. Expand the report to review warnings. |
| **Construire sans publier** (“Build without publishing”) only | Full build without writing to `gh-pages`. Follow the suggested fix in the summary if the build fails. |
| **Publier** (“Publish”) only | Rebuild, replace `gh-pages` and verify the served version. |

Each build then runs on its own for about nine minutes, plus queue time. Storage and cost depend on your project and Actions plan. A trial build is optional. If you select both boxes, the run stops with an error and publishes nothing.

> **Before publishing**, ensure you can share your Rails source, seed data and memory snapshot. Remove secrets and use disposable keys and synthetic data. Publishing replaces the entire `gh-pages` branch. For a private repository or an existing site, choose a [separate publishing repository](docs/depot-prive.en.md). Review the [security model](SECURITY.md).

### 3. Verify and share

| What you see | Next action |
| --- | --- |
| **Railsbox** missing from Actions | Check the file path, default branch and reusable workflow permissions. |
| **Construction réussie** (“Build succeeded”) | If publishing, wait for the `pages` job. |
| **Publication en attente** (“Publication pending”) or 404 | Open **Settings → Pages → Deploy from a branch → gh-pages → / (root) → Save**. Wait for deployment, then select **Re-run failed jobs**. |
| 403 or permission denied | Check Actions policies, `contents: write` for publication and `pages: write` for the Pages job. |
| Old version or custom domain | Check the Pages source and domain. Automated checks target the standard GitHub Pages URL. |
| **Fichiers de la démo vérifiés** (“Demo files verified”) | Open the URL in a private window, wait for the app and try an action. Copy the link and Markdown badge from the summary. |

The template requests a [Pages build](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) after pushing, leaving your site settings intact. It compares the page, configuration and badge with the build. Verify Rails startup in your browser.

**Optional preview.** Place `railsbox-preview.jpg` at the Rails root before building (JPEG up to 200 KiB, with sensitive data and metadata removed).

The `@main` references follow the latest Railsbox code, so they change over time. To pin your integration, use one revision containing all three reusable workflows and set `railsbox-ref` to that revision in all four calls, including the Pages check. [Advanced configuration](docs/configuration.en.md).

---

## Compatibility at a glance

|                        |                                                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| **Ruby** | 3.3.12 (`3.3-r2`, `3.3-r3`), 3.4.3 (`3.4`), 4.0.3 (`4.0`), 4.0.10 (`4.0.10`) |
| **Databases**          | SQLite and PostgreSQL; MySQL/MariaDB refused with an explicit report                                |
| **Front-end managers** | npm, pnpm and yarn through Corepack; Bun 1.4 from `bun.lock` or `bun.lockb`                           |
| **Assets**             | importmap, Propshaft, Sprockets, Tailwind, dart-sass, npm chains (esbuild, cssbundling, jsbundling) |
| **Not supported**      | outbound network, ActionCable and WebSockets                                                        |

The details, the base revisions, and what requires a change on your side:
"[Compatibility](docs/compatibilite.en.md)".

---

## Essential limits

- **The whole artefact is public.** The disk image and the memory snapshot are
  downloadable by anyone, and the visitor is root inside their VM. Never ship
  real secrets or real data ([`SECURITY.md`](SECURITY.md)).
- **Startup time varies.** Around 20–25 s for the reference demo. A large Rails
  8/PostgreSQL application took 266 s for its first emulated boot, then 22 s
  from its precomputed snapshot. Visitors use the published restoration path;
  cold boot remains a diagnostic tool.
- **No outbound network.** A gem that calls a remote service at boot will fail;
  the analysis reports it before the build.
- **No shared persistence.** Every visitor writes to their own copy, which
  disappears with the tab. `F5` resets everything.
- **This is not production hosting.** railsbox exists to _show and let people
  try_, never to _operate_.

---

## Documentation and community

| Page                                                                                | What you will find                                                             |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| **[Configuration](docs/configuration.en.md)**                                          | `railsbox.yml`, workflow inputs, PostgreSQL, seeds, auto-login, system packages   |
| **[Compatibility](docs/compatibilite.en.md)**                                          | what works, what is refused, the limits of the model                              |
| **[Performance](docs/performances.en.md)**                                             | what a visitor downloads, per-engine and throttled-CPU measurements               |
| **[Private repository](docs/depot-prive.en.md)**                                       | showcase repository, deploy key, cost of Actions minutes                          |
| **[Who this is for](docs/usages.en.md)**                                               | the profiles railsbox answers, and what it is not                                 |
| **[SPA applications](docs/spa.en.md)**                                                 | React/Vue/Vite under a URL prefix, token-based auto-login                          |
| **[Assets](docs/assets.en.md)**                                                        | Tailwind, dart-sass, npm chains: why an amd64 stage                               |
| **[How it works](docs/fonctionnement.en.md)**                                          | execution model, the path of a request, the artefact cache                        |
| **[Development](docs/developpement.en.md)**                                            | testing locally, republishing the base, building by hand                          |
| **[Field notes](docs/retour-experience.en.md)**                                        | the challenges solved — the project's memory                                      |
| **[Decisions (ADR)](docs/decisions/)**                                                 | why the structural choices were made                                              |
| **[Threat model](SECURITY.md)**                                                        | what is protected, what is not                                                    |
| **[Contributing](CONTRIBUTING.en.md)**                                                    | [Three ways to help](docs/premieres-contributions.md#english)
| **[Code of Conduct](CODE_OF_CONDUCT.en.md)**                                            | what is expected of everyone in the project's spaces                                                                       |

**[Q&A](https://github.com/pinfada/railsbox/discussions/categories/q-a)** for a
question,
**[Show and tell](https://github.com/pinfada/railsbox/discussions/categories/show-and-tell)**
to show a sandbox. Report a vulnerability privately (Security tab), never
through a public issue — see [`SECURITY.md`](SECURITY.md).

---

## Third-party licences

railsbox is MIT-licensed ([`LICENSE`](LICENSE)). It vendors the
[v86](https://github.com/copy/v86) emulator (BSD 2-Clause,
[`public/vendor/v86/LICENSE`](public/vendor/v86/LICENSE)) and the firmware it
ships: SeaBIOS (`seabios.bin`, LGPLv3) and the Bochs VGABIOS (`vgabios.bin`,
LGPL). The rootfs images published in `railsbox-assets` contain free software
(Linux, Ruby, Rails…) under their respective licences.

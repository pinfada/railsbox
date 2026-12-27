# Contributing to Railsbox

English and French are welcome. Read the [code of conduct](CODE_OF_CONDUCT.en.md).

## Where to start

[Choose one of three starter tasks](docs/premieres-contributions.md#english).

- [Ask a setup question](https://github.com/pinfada/railsbox/discussions/categories/q-a) or [report a reproducible bug](https://github.com/pinfada/railsbox/issues/new/choose). Remove credentials, cookies and personal data from logs and screenshots.
- [Report vulnerabilities privately](https://github.com/pinfada/railsbox/security/advisories/new).
- Open a small PR directly for a focused fix, a regression test or a documentation improvement.
- For a new adapter, a change to the VM, proxy or publishing workflow, [discuss the proposal first](https://github.com/pinfada/railsbox/discussions/categories/ideas). Describe the use case, success criteria and ongoing maintenance. Wait for agreement on scope before investing time.

One useful first contribution is to follow the [quick start](README.en.md#get-started-in-5-minutes) and report the first unclear step. For startup measurements, include the device, browser, network and separate first visits from repeat visits.

## Test your change

Use Git and Node.js 22.13 or later. Run these commands in your clone.

```sh
npm ci
npm test
npm run check
```

The full check also requires ShellCheck or Docker. For changes to the host page or proxy, run `npx playwright install --with-deps chromium` and `npm run test:e2e`. VM tests require disk files and are skipped when these are absent. [Full test matrix and VM setup in French](CONTRIBUTING.md#quels-tests-jouer-selon-ce-quon-touche).

Keep each PR focused. Describe the observable change, tests run and remaining gaps. For performance claims, include comparable before and after measurements. For changes affecting isolation or publishing permissions, explain the impact on [security boundaries](SECURITY.md).

The maintainer decides what to merge and release. Security fixes and reproducible regressions take priority. Review is voluntary with no guaranteed response time.

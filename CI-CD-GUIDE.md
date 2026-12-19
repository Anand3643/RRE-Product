# RRE Tally 2-Day Demo Trial: CI/CD guide

## Independence from the original application
- Work only in the `rre-demo-trial-cicd` branch of this copy. `origin` currently points to `Anand3643/RRE-Product`, the original
  project's repository: **do not push to its `main`**. For full isolation create a new empty repository and push only this branch there:
  `git remote add demo <url>` then `git push demo rre-demo-trial-cicd`.
- The demo has its own app id, install folder, shortcuts and data folder (`%APPDATA%\RRETallyTrialDemo`).
- The release workflow refuses to run in `Anand3643/RRE-Product`. No existing workflow was changed (there was none).
- Nothing is pushed or published automatically by any script in this folder.

## Pipeline
| Workflow | Trigger | Steps |
|---|---|---|
| `demo-ci.yml` | push / pull request on `rre-demo-trial-cicd`, manual | code checks, security, all `test_*.js`, then build, package inspection, install smoke test, release files as an artifact |
| `demo-release.yml` | tag `demo-vX.Y.Z` in the demo repository | runs the CI, then creates a GitHub release, only if everything passed |

The project has no lint or TypeScript configuration; `scripts/ci/check.js` does syntax, local-import, script and dependency checks.

## GitHub settings
- Secrets: **none**. The build does not need the license private key and must never receive it.
- Variable `RRE_DEMO_RELEASES=true` in the demo repository only (enables releases).
- Workflow permissions: the publish job alone gets `contents: write`.

## Running locally
```
npm ci
npm run setup:inventory                 # Python 3.12, for the inventory tests
node scripts/ci/check.js
node scripts/ci/security.js
node scripts/ci/run-tests.js unit|browser|all     # browser suites need Microsoft Edge
```
`run-tests.js` writes `test-report-<group>.md`. A suite that prints failures counts as failed even if it exits 0.
`scripts/ci/known-failures.json` lists suites that are reported but do not block; keep it empty unless you accept a specific failure.

## Building the installer and ZIP
```
powershell -File scripts\build-python.ps1            # once
$env:DEMO_VERSION='1.0.1'
node scripts\build-trial-demo.js
node scripts\ci\verify-package.js dist-trial\win-unpacked
node scripts\ci\package-release.js                   # releases\1.0.1\
```
`scripts\ci\smoke.ps1 -Installer <setup.exe>` installs and tests the result. It runs only on a clean machine (it refuses if demo data exists).
The offline speech model (`models\Xenova\whisper-small`, not in git) is bundled only if present on the building machine; a CI build
does not contain it and the voice feature asks the Owner to download it.

## License keys
`node scripts/make-license-keys.js --init` once (already done on the development PC: private key in
`%USERPROFILE%\.rre-license\private.pem`). **Back that file up; never commit or send it.** `node scripts/make-license-keys.js 5` prints keys.
Keys are not tied to one computer: one key works on any installation. Replacing the key pair needs a rebuild and invalidates old keys.

## Version management
The demo version is separate from `package.json`: set `DEMO_VERSION`, or tag `demo-v1.0.1` in the demo repository.

## Rollback
Delete or mark the bad GitHub release as pre-release, re-publish the previous installer, and fix forward with a higher version
(`git revert <commit>`, new tag). Installing an older Setup over a newer one keeps customer data.

## Troubleshooting
| Symptom | Cause / fix |
|---|---|
| `build-python is missing` | run `scripts\build-python.ps1` |
| `npm audit did not run` | no network |
| new high/critical vulnerability | upgrade the dependency, or record a reasoned exception in `scripts/ci/audit-allow.json` (critical cannot be excepted) |
| Windows SmartScreen warning | the installer is not code-signed; add a certificate to sign it |

## Known limits
Expiry is enforced on the customer's PC (signed state, forward-only clock); it is not server-side and a skilled user can modify the program.
There is no registration step, payment integration or CRM link. High-severity dependency advisories are accepted and listed in
`scripts/ci/audit-allow.json`.

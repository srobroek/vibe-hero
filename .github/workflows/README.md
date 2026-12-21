# GitHub Actions workflows (vibe-hero distribution, spec 002 / US2)

Three workflows implement the release pipeline. The design intent and the
machine-verifiable invariants are spelled out here. The release-workflow
safety properties are enforced by
`packages/server/test/integration/release-workflow.test.ts`.

## `ci.yml` — build, test

- Runs on every `pull_request`, in the merge queue (`merge_group`), on `push` to
  `main` (never on tags), nightly (`schedule`) and on `workflow_dispatch`.
- One job: `setup-ci` (Node 22 and pnpm 10, pinned in `mise.toml`, plus the pnpm
  install), a single `pnpm --filter @vibe-hero/server build`, then the Vitest suite
  through the shared `actions/test`. The packaging tests reuse that build
  (`VIBE_HERO_DIST_PREBUILT=1`) and build it themselves when the variable is unset.
- A pull request runs only the tests Vitest `--changed` selects, and only when every
  changed path is a test file Vitest includes (`packages/server/vitest.config.ts`),
  TypeScript under `packages/server/src`, or a known non-input (docs, specs, markdown).
  A source change also runs the packaging tests, which exercise the built `dist/`. Any
  other path (a lockfile, for one) runs the whole suite. A source change or any other
  path also smoke-tests the built server on Node 18 and 20 (the compatibility checks);
  a PR that changes only test files or known non-inputs skips them.
- A release-please PR (head branch `release-please--*`) checks out its exact head commit,
  runs the whole suite on Node 22 and 20, and both smokes.
- Merge queue, `main`, nightly and manual runs do the same: the whole suite on Node 22,
  then on Node 20 (same build), then the built-server smoke test
  (`packages/server/scripts/smoke-built-cli.mjs`: MCP handshake, `get-offer` and the
  offline bundled catalog, with the tool count and offer shape the packaging tests
  assert) on Node 18 and 20. The server declares `engines.node: >=18`, but the locked
  Vitest needs Node 20.19 or newer (`pnpm-lock.yaml`), so Node 18 gets the smoke test only.
- The required check is `ci-gate / verdict`.

## `release-please.yml` — release-PR gate (single-package)

- Runs on `push` to `main`.
- `googleapis/release-please-action@v4` in **single-package mode**
  (`release-please-config.json` + `.release-please-manifest.json`, one component
  rooted at `packages/server`, simple `v{version}` tags — FR-017).
- Maintains the bot release PR; merging it cuts the GitHub release + tag (the
  single human approval point and single source of version truth — FR-013).
- Permissions: `contents: write`, `pull-requests: write`.

## `release.yml` — npm publish (OIDC) + marketplace pointer

- Runs **only** on `release: published` (the release release-please creates), not
  on arbitrary merges.
- Permissions: `id-token: write` (OIDC Trusted Publishers + provenance),
  `contents: write` (commit the regenerated marketplace pointer).
- **No long-lived npm token (FR-014 / SC-005):** authentication is
  `id-token`-based npm Trusted Publishers. This workflow references no
  `NPM_TOKEN`/`NODE_AUTH_TOKEN` secret and sets no `NODE_AUTH_TOKEN` env.
- Publishes with `pnpm --filter @vibe-hero/server publish --access public
  --provenance --no-git-checks`. `--provenance` emits the npm provenance
  attestation.
- **Atomic ordering (FR-016):** publish to npm **first**; only on success
  regenerate + commit the marketplace pointer. A failed publish fails the job
  before the marketplace advances, so npm stays the source of truth and the
  marketplace is never pointed at a version that does not exist. The pointer
  commit is idempotent (regenerating from the merged version yields the same
  pointer; a re-run or the next release reconciles).

## One-time maintainer bootstrap (out-of-band)

Because a Trusted Publisher can only be attached to an existing npm package, the
first publish of `@vibe-hero/server` is a one-time manual `npm publish`
(maintainer, 2FA). After that, the maintainer configures the npm Trusted
Publisher on npmjs.com (link the package to `srobroek/vibe-hero` + the
`release.yml` publish workflow). All subsequent releases publish via OIDC/CI —
no further manual publishes, no stored credential. See `RELEASING.md` and
`specs/002-distribution/spec.md` FR-014/014a.

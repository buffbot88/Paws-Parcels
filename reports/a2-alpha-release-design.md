# A2 — exact-commit Alpha release: design checkpoint

**Status:** Investigation only. No updater fix, deployment, service restart, migration, host configuration change or approved rollout/rollback plan yet. This does not close the A2 release gate.

## Verified local and Alpha facts

- The existing workflow starts the host's current `scripts/update.sh`, which runs `git pull --ff-only`, builds, restarts, and only then compares host HEAD with the CI-provided SHA. The check can discover the wrong commit only after it has been built and restarted. Manual dispatch also uses `github.sha` without independently establishing that CI verified it.
- On the inspected Alpha host, `paws-and-parcels.service` is active with working directory `/var/oled/data/pawsandparcels` and runs Node from `server/src/index.ts` in that checkout. Apache serves `/var/oled/data/pawsandparcels/dist` directly. Thus code checkout and client build share live paths; a failed in-place build can affect the served website before a restart. Git HEAD at inspection was `af4db76021a0679f60881a6fd172a5ce7d069a64`, with untracked `backups/` and `dist-bak-20261107-210646/`; neither was changed. Git HEAD is not proof of the code currently serving traffic.
- Alpha's Apache config separately aliases `/BrowseAssets` to `deploy/BrowseAssets`. Catalog retirement needs a reviewed host change; merely building a different `dist` does not remove the alias.
- Server startup invokes the migration runner and synchronizes static content. Consequently a restart may modify the database even when the updater does not explicitly invoke `npm run migrate`. Do not restart without evaluating the actual database state and obtaining any separately required migration/data approval.

## Requirements for a candidate release mechanism

1. Bind the deployment request to a full immutable commit SHA and successful CI evidence for that exact SHA. Reject missing, malformed, unverified, wrong-repository and unauthorized manual requests before any build or restart. A manual rollback needs an explicit separate authorization and verification policy; dispatching an arbitrary branch head is not proof of verification.
2. Serialize all deployers at the host, not only workflow runs, and prevent a delayed old successful CI run from silently replacing a newer accepted release. Define safe handling for overlapping/manual jobs and stale releases.
3. Fetch and verify the SHA without moving or overwriting the live checkout, its untracked files or the database. Build and validate the client and dependencies in an isolated release location; identify the source commit in the resulting artifact. A failure here leaves the active code and webroot unchanged.
4. Resolve the bootstrap problem: an old host checkout's updater cannot be trusted to enforce the new gate. The controlled bootstrap must itself come from the verified revision or an independently installed trusted deployment controller. An after-the-fact `git rev-parse` alone is insufficient.
5. Choose and test an explicit promotion mechanism for both server code and the Apache webroot, with preflight, service health checks, release serialization, failure handling, and an operator-observable record of active version. The existing service working directory and Apache `DocumentRoot` do not currently point to independently switchable releases; implementing isolation likely requires a reviewed host layout or configuration change. Avoid claiming an atomic server-and-client cutover unless it is proven.
6. Assess database migration and synchronization on startup, compatibility between old and new code, account sessions, backup validity and restore/rollback. Code or a symlink rollback does not undo a database migration or reliably restore authentication guarantees. Obtain separate approval before any production data/schema action or session invalidation.
7. Include retiring the Apache catalog aliases without deleting legacy asset data, test both old URLs including subpaths, validate Apache configuration, and make its reload/rollback explicit. Do not conflate static catalog retirement with changing the separate reference archive.
8. Before promotion, require A1 and all other applicable security and game-journey gates; after promotion, verify the served artifact, active service, game, real auth and both old catalog routes. Capture evidence, not just a successful command.

## Minimum isolated acceptance tests

- Newer branch head while deploying an earlier verified SHA: only the approved SHA can be staged, and no promotion occurs if policy rejects stale releases.
- Missing/invalid SHA; non-successful or mismatched CI; arbitrary manual dispatch; bootstrap using an older host script; dirty/untracked host files: no build or restart.
- Concurrent host deploys and overlapping old/new workflow completions: at most one promotion, with stale jobs rejected.
- Dependency/build failure, failed promotion, failed restart and health-check failure: exercise the defined recovery and verify the client and server actually serving, not only the Git checkout. Include rollback after startup migration or deliberately block it until migration safety is established.
- Simulate Apache alias removal and rollback, confirm both `/BrowseAssets/` and `/asset-catalog/` return 404 or 410, including retained old files and subpaths.

## Next step

Independently review the candidate and choose a host release layout and promotion/rollback procedure before implementation. Any production host configuration changes, schema or data actions need the appropriate approval. A1's unresolved design and the A3 ticket issue remain separate release blockers.

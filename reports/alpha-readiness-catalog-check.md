# Alpha readiness and catalog retirement checkpoint

**Status:** In progress. No deployment, migration, production-data change, service restart, or host configuration change has been made. The previous A1 security checkpoint and the exact-commit A2 release gate remain in force. The user requested a working game, retirement of the old public catalog while retaining its content for a future, easier-to-read catalog, and an Alpha update with limited monthly credits.

## Current checks

- The public `/game` page rendered Clover Village in an existing browser session. This is not proof of current serving commit, login behavior, persistence, multiplayer, or release readiness. No live gameplay actions were performed.
- An isolated local browser test used development login and a fresh in-memory SQLite server, not Alpha or player data. It created a test courier, connected to Clover Village, rendered the 3D world, and after reload restored the same joined courier. Its successful run reported no page errors, console errors, or local 5xx responses. This is not real Hub OIDC or a two-player, quest-completion or persisted-database test.
- TypeScript passed. The latest expanded local backend/session/admin/callback run, excluding `fresh-migration.test.ts`, `sqlite-backup.test.ts`, `static-client.test.ts` and `visual-capture.test.ts`, produced 582 passes and five failures: three sign-out ordering cases, a cloned OIDC callback exchange, and a WebSocket ticket still usable after logout. The admin server and client account-binding and parallel-read regressions now pass locally; the change is undergoing independent review. A1 is not production-ready; A3 implementation has not been authorized.
- The targeted `tests/server/catalog-retirement.test.ts` run passed 19 tests, checking both legacy paths including retained or accidentally mounted catalog directories, GET/HEAD requests and the game entry. This tests the Node static handler, not Alpha's Apache routing.

## Catalog retirement

- Public `https://pawsandparcels.agpstudios.org/asset-catalog/` returned 404 when checked. `https://pawsandparcels.agpstudios.org/BrowseAssets/` still displayed the old catalog.
- Read-only Alpha inspection found `/etc/httpd/conf.d/00-pawsandparcels.conf` has explicit `/BrowseAssets` aliases to the retained `deploy/BrowseAssets` directory. Node changes cannot remove these Apache aliases. Their removal, configuration validation, reload and a rollback procedure remain to be reviewed and performed safely. Do not delete catalog sources, generated archives, reference assets, or backup directories.
- Local uncommitted changes remove the obsolete Node mounts, reject both retired route prefixes in the static handler even if old files are mounted, update the legacy documentation, and update the release workflow to require 404 or 410 on both old URLs. These changes are not deployed. The workflow's pre-existing exact-commit flaw remains; the catalog smoke-check change does not solve it.
- No replacement catalog has been designed or built yet.

## Remaining work

1. Complete review of the existing server-backed A1 recovery proposal before deciding on any storage or protocol implementation; resolve the recorded session, callback, admin, teardown and compatibility regressions without losing existing coverage.
2. Resolve the separately gated WebSocket ticket issue and verify relevant local and isolated game/player journeys, including real identity-provider and multi-player behavior where authorized and available.
3. Review `reports/a2-alpha-release-design.md`, then implement and test A2 exact-commit selection before any Alpha build/restart. Review the host Apache alias change and an explicit rollout/rollback plan, including any migration or session impact requiring separate authorization.
4. Deploy only a verified, approved revision after all applicable release gates are met; verify the live game and both catalog addresses. Do not treat a successful local page load as a deployment approval.

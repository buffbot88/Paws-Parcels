# Paws & Parcels — backend audit and implementation plan

Date: 2026-12-04  
Scope: repository source, current release boundaries, automated server tests, and an isolated session-security reproduction. This is not an external penetration test or a production deployment assessment. No backend source, data, or production configuration was changed.

## Executive summary

The game already has substantial server-authoritative functionality. Authentication, multiplayer presence and movement, quests, combat, inventory, equipment, dungeon code, crafting, upgrades, and administration all have implementations and tests. Some planning documents lag the code. Passing isolated tests is not proof of the full player journey or release readiness.

One security defect was confirmed: a logged-out session token can be renewed after its ordinary expiration while the refresh grace window is still open. The current release intentionally permits only Clover Village; Happy Valley and the Den are closed server-side and are not available in the playable client map. Do not open those areas merely to make a test pass; first decide the release scope and verify ownership and rewards.

## Findings by priority

### P0 — Revoked session can be refreshed after expiry — confirmed locally

**Evidence.** `server/src/auth/sessionRevocation.ts` removes revocation entries at the token's original expiry. `server/src/auth/index.ts` allows recently expired tokens to be refreshed within a configurable grace period. `server/src/routes/auth.ts` checks the revocation table when refreshing. The refresh test in `tests/server/session-refresh.test.ts` mocks the revocation store, so it does not exercise the combination. The configured default grace is 86,400 seconds; the live deployment's setting was not inspected.

**Reproduction.** In an isolated in-memory database with a 60-second refresh grace and a five-second test token, logout returned 200 and refresh was rejected while the token was still valid. Once it expired, normal access validation rejected it, but refresh returned 200 and issued a new token. This was a local test account only; no production account was accessed.

**Impact.** A previously obtained session token can potentially regain access after logout or rotation during the grace window. This is a release blocker until corrected and tested.

**Proposed fix.** Retain a revocation for the entire interval in which the original token can be accepted for refresh, including expiry boundaries; test logout and rotation across expiry, grace-end, absolute-session limits, blocked accounts, and the cleanup path using the real revocation store. Review existing data and session behavior before choosing any deployment/migration step.

### P1 — Dungeon completion rewards are not an atomic operation — source-level risk

`server/src/index.ts` completes the dungeon run and then grants Stamps and XP through separate calls. `server/src/models/Dungeon.ts` treats an already completed run as finished. A failure between those operations could therefore persist completion without all rewards. This failure was not injected or reproduced in the audit.

**Proposed fix.** Add a failure-injection regression that verifies completion, currency, XP and relevant audit records are all committed or all rolled back, while retries never duplicate rewards. Then make the operation transactional or use an explicitly idempotent recovery design. Check monster loot and other relevant reward paths separately; do not assume they share this issue.

### P1 — Release scope and actual gameplay do not match broader roadmap language — confirmed in source

`src/game/Maps.ts` lists Clover Village as the only launch/playable zone. `server/src/ws/launchBoundary.ts` rejects Happy Valley and all dungeon instances. `tests/server/launch-boundary.test.ts` verifies that behavior. Dungeon and crafting code in `server/src/models/Dungeon.ts` and `server/src/models/Crafting.ts` exists, but that does not mean the full dungeon loop is playable in the current release. Some status statements in `README.md`, `ROADMAP.md`, and `design/phase6-plan.md` are older than the implementation.

**Decision needed before implementation:** keep the first release village-only, or plan a later release with Happy Valley and the Den. Opening dungeon instances requires more than adding a zone name: ownership, isolation and client map handling must be checked together.

### P1 — Administrative confirmation is not fresh authentication — confirmed in source

In `server/src/routes/admin/legacy.ts`, step-up token issuance requires an authenticated actor and a reason; it does not itself verify a fresh identity challenge. The existing short-lived, single-use token and audit trail are useful confirmations, but should not be described as re-authentication.

**Proposed work.** Decide whether high-risk actions require a fresh ASHAT Hub authentication or another supported verification; check the identity provider's actual capabilities before designing the flow. Until then, accurately describe the existing protection and limit administrative access through operational controls.

### P1 — Deployment abuse protection and recovery are unverified

WebSocket message limits exist in `server/src/ws/gameServer.ts`. The inspected application request path did not establish a central rate limiter for authentication endpoints; an upstream proxy or hosting provider may provide one, but that was not checked. Backup and restore utilities exist in `server/src/db/backup.ts` and `scripts/`, but actual scheduling, off-host retention, and a recovery drill are unknown.

**Proposed work.** Verify production ingress protections, rate limits, secret handling and monitoring without exposing credentials. Restore a test backup into an isolated environment and verify a sample of character, economy and quest data. Record the actual recovery procedure and evidence.

### P2 — End-to-end, concurrency, and browser release gates remain open

`.github/workflows/ci.yml` runs typecheck, unit tests, content validation and build, but not Playwright. `tests/e2e/combat.spec.ts` can skip when navigation or targeting fails, so it is not sufficient as a mandatory combat gate. The production release, staging environment, multi-client behavior under load and browser matrix were not tested in this audit.

**Proposed work.** Define a release-specific acceptance suite that fails rather than skips when a required feature is unavailable. For village-only scope, cover sign-in, two players, the courier circuit, inventory, disconnect/reconnect and persistence. If Happy Valley and the Den are approved for a later milestone, add combat, dungeon isolation, boss completion, rewards, crafting, equipment and failure/restart tests. Run concurrency and load checks against an isolated staging environment and agreed targets.

### P2 — Collectible systems need contracts before asset production

Existing item and equipment data should not be confused with a complete pet, mount or premium-cosmetic backend. No pet-following or rideable-mount implementation was found in the inspected client/server paths; cosmetic model attachment and ownership requirements remain to be defined. The user's intended cosmetic rarity is visual/prestige only, and mounts must not grant speed advantages. The older roadmap's no-real-money language conflicts with the later user direction for future premium cosmetics; the business and purchase architecture are not yet decided.

**Proposed work.** After the security and release foundation, define server-authoritative ownership, catalog IDs, unlock/equip and entitlement validation, shared character attachment rules, audit and recovery. Treat payment processing, receipts, platform policies, refund handling and commerce security as a separate, explicitly approved project. Do not assume that a generated GLB is automatically usable in the current character pipeline.

## Verification performed

- `node node_modules/typescript/bin/tsc --noEmit`: **passed**.
- 12 focused backend test files: **115 tests passed**.
- Broader server test run: **50 files, 491 tests passed**. This overlaps the 115 focused tests; do not add the counts together.
- Four server test files were excluded because their fixtures perform their own file deletion: `fresh-migration.test.ts`, `sqlite-backup.test.ts`, `static-client.test.ts`, and `visual-capture.test.ts`. Their outcomes are **not established by this audit**.
- The local logout/refresh defect was reproduced with real auth handlers and revocation storage in an in-memory SQLite database.
- No browser journey, load test, external identity-provider integration, staging deployment, production settings or operational backup was verified. The earlier Pip dialogue-advance and touch tests remain unresolved.

## Recommended independently reviewable sequence

1. **Session security:** add a real-store expiry-boundary regression, fix revocation retention and rerun focused plus broader backend tests. Review deployment/session impact before release.
2. **Durable rewards:** reproduce or rule out partial dungeon completion with failure injection; fix only demonstrated failures and prove exactly-once retry behavior.
3. **Release decision:** choose village-only or an expanded scope. Align server and client gates only for the selected release, with ownership/isolation tests; do not silently enable content.
4. **Release confidence:** complete the selected end-to-end journeys, multi-client and recovery tests; check ingress rate limits, admin verification and deployment operations.
5. **Collectible foundations:** agree on ownership and asset contracts; implement a small end-to-end cosmetic or companion pilot before expanding the catalog. Commerce remains a separate decision.

Each phase should be separately reviewable and reversible, with actual test results and remaining gaps reported. No implementation has been authorized by this audit choice.

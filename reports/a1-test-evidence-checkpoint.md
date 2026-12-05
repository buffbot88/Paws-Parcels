# A1 and admin — local test evidence checkpoint

**Status:** Investigation only; no changed expectations, release clearance, implementation or production evidence. The owner supplied a later test summary; its original output, test command, fixture scope, environment, timestamp and source revision have not yet been located in the available conversation records or local work logs. The checkpoint therefore records the user's report, not an independently verified execution.

## Owner-reported local run

**1,227 passed / 1,236 total; 9 failed.** This arithmetic is consistent with the failure groups below, but is not verification of the test run.

| Area | Reported failures | Reported observation | Interpretation pending evidence |
|---|---:|---|---|
| OIDC callback | 1 | Two exchange attempts, test expected one. | Investigate single-use callback/attempt claim; the later targeted reproduction observed two mocked game-callback requests, not proven exchanges with the real provider. |
| Sign-out ordering | 3 | Queued logout operations returned `superseded`, test expected `confirmed`. | Investigate captured family and competing transition obligations; do not change expectations merely to pass. |
| WebSocket ticket | 1 | A ticket issued before logout remained usable. | A3 remains a separate security and release gate; do not claim HTTP logout closes tickets or sockets. |
| Admin visual capture | 4 | HTTP 401 instead of the expected 403 or 201. | Determine authentication/fixture setup and actual handler behavior before drawing a cause or changing a test. |

**Provenance still needed:** raw test output (including all failure names and stacks); exact command and whether the four previously excluded deletion-bearing fixtures ran; checkout revision and working-tree changes at execution; runtime/OS; test isolation, configuration and output locations; timestamp. Treat any further reproduced run as a new, separately identified result. Do not run a destructive fixture against the real project or player data.

## Distinct earlier evidence — not the same run

The existing `reports/a1-session-security-implementation.md` records **613 passed and 5 failed** in an expanded local run that excluded `fresh-migration.test.ts`, `sqlite-backup.test.ts`, `static-client.test.ts` and `visual-capture.test.ts` because their fixtures delete files. The five were three logout ordering cases, one copied callback, and one A3 ticket failure. This run predates the latest displayed-route and encoded-item changes.

The same report records **78 focused admin tests passed**, and a separate browser batch of **8 passed, 1 failed**. The browser failure is the encoded item-editor route losing unsaved text after a synthetic stale hash-change event. These are different suites and cannot be added to or substituted for the owner's reported 1,236-test run. Further editor-routing repairs require owner direction under the existing stop decision.

At this checkpoint the local Git HEAD observed is `f5037d5fd55af80ba81d7223b26a7af7bd0afb39`; `reports/a1-protocol-decisions-and-threat-model.md` has uncommitted modifications. This is **not evidence** that the owner's reported test run used this HEAD or working tree. Preserve the worktree and do not reset, clean or rewrite it.

## New targeted reproduction — current checkout

On 2026-12-04 at 21:10 local time, with observed HEAD `f5037d5fd55af80ba81d7223b26a7af7bd0afb39` and an uncommitted change to the decision register, the following deliberately limited run executed unchanged mock-browser tests:

```text
node node_modules/vitest/vitest.mjs run tests/net/oidc-callback-race.test.ts tests/net/session-refresh.test.ts --reporter=dot -t 'does not exchange the same attempt|honors a sign-out queued|preserves queued sign-out|does not lose an explicit sign-out'
```

Result: **4 failed, 33 skipped across 2 files**. The cloned callback test expected one exchange but observed two (`tests/net/oidc-callback-race.test.ts:77`). The three logout cases at `tests/net/session-refresh.test.ts:275,300,332` each expected `confirmed` and observed `superseded`. This separately reproduces the four corresponding *test observations* in the owner's report, not the full 1,236-test totals, production behavior or a real Hub exchange. Mocks and an in-process lock queue are not browser or multi-worker evidence. No test expectations were changed. The deletion-bearing visual-capture fixture was not run.

## Source investigation of the four authentication failures

A separate read-only source review and the targeted run above distinguish the following mechanisms from production behavior:

- **Cloned callback:** the test uses two independent copies of session storage, one shared local-storage object and a mocked, queued lock. The first callback clears only its own state/verifier while leaving the shared generation usable; the second can pass the same check and make another request to the mocked **game callback** (`public/oidc-callback.html:134–157,173–186`; test `tests/net/oidc-callback-race.test.ts:24–78`). This is not evidence of two successful exchanges at the real Hub. The inspected game handler has no shared attempt claim before its upstream call (`server/src/routes/auth.ts:125–144`).
- **Waiting login before sign-out:** sign-out captures a generation before the lock wait. The earlier-queued dev login changes that generation first; with no matching transition, logout returns `superseded` before its intended request and cleanup. Test `tests/net/session-refresh.test.ts:255–277` and `src/ui/LoginOverlay.ts:227–244,404–420`.
- **Legacy promotion then 401:** two automatic generation transitions overwrite the single stored transition record. The queued logout cannot match its original generation to the final one and returns `superseded`. Test `:280–302`; `src/ui/LoginOverlay.ts:175–203,237–244,510–541`.
- **Silent-resume PKCE:** the login marks a non-automatic new generation after the queued logout captured the previous generation, so the sign-out returns `superseded`. Test `:305–334`; `src/ui/LoginOverlay.ts:452–464,489–503,569–584`. The fixture has already cleared local credentials after 401; that is not evidence of server revocation.

In each failed test, assertions after the first failing assertion did not run. These explain observed local mock behavior, not the final A/B protocol semantics or the real provider.

## Admin visual-capture investigation — probable fixture mismatch

The test file `tests/server/visual-capture.test.ts` mocks account lookup and configures an empty `:memory:` database, but does not create the session-revocation table or seed account-status records. The current authentication middleware checks revocation **before** account lookup (`server/src/middleware/auth.ts:64–74`); `isSessionRevoked` treats a missing revocation table as revoked (`server/src/auth/sessionRevocation.ts:5–10,50–51`). The capture handler returns immediately when `requireAdmin` fails (`server/src/routes/visual-capture.ts:27–29`). This makes an outdated fixture a **strong candidate** for the reported 401s, not a proven explanation of the unseen 1,236-test run.

A delegated synthetic in-memory **authentication** probe reported `401 SESSION_REVOKED` for Member, Developer and Admin inputs against an empty revocation store; it did not invoke the capture handler or run the original Vitest file. With only the table added it reported unavailable account status; after supplying an active status it reported Member denied and Developer/Admin authenticated, while revoked and suspended cases still denied. The full handler, collision behavior and original run remain unverified. The direct handler fixture also bypasses the HTTP CSRF middleware; neither this probe nor a handler-only test proves CSRF behavior.

A future safe reproduction should use an isolated in-memory schema and synthetic active account/status rows, a memory-only or otherwise non-destructive capture filesystem, and capture actual status **and error code**. Preserve `403` Member denial, `201` authorized capture and the collision's `409` expectations; retain negative tests for missing/unavailable revocation storage, revoked token/family and suspended/unavailable account status. Do not make fail-closed authentication permissive or merely change the expected codes. The original fixture recursively deletes temporary directories and the capture handler also performs filesystem cleanup; neither was run here.

## Investigation boundary

Inspect current tests, fixtures and source; record observed causes and hypotheses separately. A safe targeted reproduction must establish isolation and avoid destructive fixture cleanup against project or user data. Preserve all regression expectations and test security properties. No A1 protocol implementation, signing-key change, migration, session invalidation, A3 implementation, commerce activation, catalog retirement, server configuration, or deployment follows from this checkpoint.

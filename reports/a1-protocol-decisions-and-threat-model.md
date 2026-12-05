# A1 — Protocol decision register and threat model

**Date:** 2026-12-04 (local date; some evidence logs use UTC)  
**Status:** Design and threat modeling only. The selected choices below guide specification work; they do **not** authorize implementation, a schema or key change, migration, session invalidation, production data change, A3 WebSocket work, deployment or commerce activation. This document is not a security sign-off.  
**Scope:** Paws & Parcels' own game-session protocol and its ASHAT Hub OIDC handoff. The game’s session credential is not automatically an OAuth refresh token. Requirements from OAuth specifications apply where their protocol and roles actually apply; here they also inform the game's separate session design.

## 1. Executive summary

The proposed A1 is a **new trust boundary**, not an extra claim in the existing JWT. The owner chose to develop opaque random game-session credentials backed by an authoritative shared store first, subject to validation; final credential acceptance remains open. The owner also selected memory-only game-session credentials in the browser and a session recheck in the same transaction as a protected database mutation. When sign-in or refresh outcomes are uncertain, the chosen recovery direction is a fresh sign-in, after a confirmed fence/revocation where possible and an honest warning where it is not.

These choices do not yet specify how to safely hand a credential across the ASHAT Hub redirect, how long a proof remains usable, how legacy clients transition, how all protected resources and workers share one boundary, or how session checks interact with WebSocket tickets and external effects. **Do not build or deploy from this register until its blocking open decisions, threat review, testing and separate authorizations are complete.**

Practical consequence: a full page reload or a new tab cannot recover the game bearer from web storage. It needs a new sign-in flow. An existing Hub session might make that flow less intrusive, but actual Hub behavior, popup support and the supported browser experience have not been verified. An attempt secret or PKCE verifier needed across a provider redirect is a separate issue; selecting memory-only game credentials did not approve storing those proofs or a particular redirect design.

## 2. Evidence and trust boundaries

### Observed in the local working tree

- The existing game stores a JWT in origin-wide `localStorage`, has a legacy tab-storage fallback, keeps OIDC state and PKCE verifier in `sessionStorage`, and redirects the entire page through the Hub. `src/ui/LoginOverlay.ts`, `public/oidc-callback.html`.
- The callback checks OIDC state in each browser document, while the inspected game server callback exchanges the code and issues a game session without a shared server-side attempt claim. It verifies the Hub ID token's signature, issuer and audience; a registered nonce contract was not established in the inspected client. `server/src/routes/auth.ts`, `server/src/auth/oidc.ts`.
- Protected game routes accept a bearer or `paws_session`; refresh and logout also fall back to that cookie. Login and refresh set it, and logout clears it. The game JWT verifier does not require a new protocol version or audience, so a new claim using the existing signing key is not an isolation boundary. `server/src/middleware/auth.ts`, `server/src/routes/auth.ts`, `server/src/auth/index.ts`.
- Each Node process opens its own SQLite connection; local code uses transactions for some refresh, revocation and character writes. Shared-file topology, worker count, locking/durability configuration and backup behavior on Alpha remain unverified. A transaction on one connection is not proof that every active worker uses the same state. `server/src/db/connection.ts`, `server/src/auth/sessionRevocation.ts`.
- Character creation checks authorization in the route before later work and a separate model transaction; an authorization check at request entry is not, by itself, a commit-time revocation fence. This is source evidence, not a reproduced production incident. `server/src/routes/characters.ts`, `server/src/models/Character.ts`.
- Admin requests use a distinct CSRF cookie/header. The source middleware sets CORS headers, but setting or withholding response headers is not the same as rejecting an unwanted request. Do not weaken the existing control while designing a replacement. `src/admin/api.ts`, `server/src/middleware/index.ts`.
- A3 tickets are process-local and bound to account/character, not family. A1 HTTP revocation alone cannot guarantee ticket invalidation or close live sockets. `server/src/ws/tokenStore.ts`, `server/src/ws/gameServer.ts`.

### Not established

The [public Alpha client configuration](https://pawsandparcels.agpstudios.org/client-config.txt) returned an empty `gameServerUrl`; the inspected local client interprets that as same-origin. This does **not** establish the currently serving revision, actual proxy destination, cookie scope, Hub provider features, worker topology, database sharing, browser support, production secrets or payment configuration. No production records, credentials, purchases, migrations or host changes were accessed or performed for this document.

### Boundaries to test

1. Browser execution context and web storage ↔ game's new auth endpoints.
2. Game server ↔ ASHAT Hub authorization/token/JWKS endpoints, including provider timeouts and one-time authorization-code consumption.
3. New credential verifier ↔ legacy verifier and cookies; old clients/workers must not become an alternate route for a new credential.
4. Every worker and protected mutation ↔ one authoritative session/attempt store and database commit ordering.
5. HTTP sessions ↔ WebSocket tickets and already-open sockets (A3, separate authorization).
6. Admin and other protected routes ↔ origin/CSRF controls, proxy, operational logs, backup and support.

## 3. Protocol decision register

**Selected** means the owner selected a design direction, not its implementation. **Proposed** is a recommendation requiring review and, where applicable, owner selection. **Open** is not settled.

| ID | Decision | Status | Rationale, consequence and remaining evidence |
|---|---|---|---|
| D01 | New cookie-independent game-auth boundary; new protected requests must not use or alter the legacy session cookie. | **Selected** | A delayed old cookie must not select or overwrite a new session. Specify and test all covered routes and both directions of new/legacy credential rejection. |
| D02 | Develop opaque random game-session credentials backed by an authoritative shared store **first**. | **First design candidate selected; final acceptance open** | No JWT claims or shared legacy signature; each protected call needs a valid store lookup. Establish isolation, latency, capacity, availability and fail-closed behavior. A separate-key JWT remains an alternative; no final credential form, store technology, schema, digest key or deployment is approved. |
| D03 | Keep game-session credentials in browser memory only. | **Selected** | Reload, closed/restarted browser and a new tab require a fresh game sign-in flow. It reduces persistence, **not** active XSS or malicious-extension risk. Provider-attempt proof storage/handoff is a separate open decision. |
| D04 | Unknown login/refresh → fresh sign-in after confirmed cancellation/revocation where possible; otherwise warn the old server session may still be valid. | **Selected** | Never retry an exchange or assume a lost response means no server effect. A new sign-in does not revoke an inaccessible predecessor or successor. |
| D05 | Recheck authorization at the protected database change's commit boundary, in the same authoritative transaction as revocation ordering. | **Selected for protected DB changes** | If revocation commits first, reject the later database mutation. If the mutation commits first it can have happened before sign-out confirmation. Define complete route coverage, account status/permissions, expiry and multi-store behavior. External effects are not covered by a local DB transaction. |
| D06 | A's family revocation and pending B's cancellation/revocation are separate obligations and results. | **Required invariant** | Each has its own proof and target. Cancellation after issuance must report the actual result, not claim B was never issued. Confirmed cancellation cannot undo prior B actions. |
| D07 | Coordination failure and unconfirmed logout | **Selected** | Where same-origin coordinated authentication requires browser cross-tab locks, block with an explanation if locks are unavailable; do not silently fall back. If the lock cannot be obtained, do not mutate shared credentials; warn and permit retry. With the lock held but logout unconfirmed, clear local credentials and warn. Do not keep an access bearer elsewhere while claiming it was cleared. Memory-only v2 must preserve the intent of these policies; whether and how its coordination uses locks is open. |
| D08 | OIDC transport and post-redirect handoff | **Open; popup is a candidate** | A whole-page redirect destroys in-memory credentials. A popup that returns the short-lived authorization response to a still-live initiating document could keep the game bearer and attempt secret in that document’s memory, but popup blockers, opener lifetime, exact origin/window binding, cross-origin isolation and provider compatibility need testing. No popup or fallback is approved. |
| D09 | Game-session access vs renewal credential model | **Open** | Decide one rotating game credential or separate narrow access/renewal credentials, lifetimes, audience and per-request verification. Both stay in memory under D03. More token types create more expiry, disclosure and recovery cases. Do not claim today's JWT is already an OAuth refresh token. |
| D10 | Attempt, cancellation, status and predecessor-revocation proofs | **Open; capability model proposed** | Generate with a cryptographic RNG, bind to one purpose, operation/attempt, immutable parameters and expiry; store verifier rather than plaintext where feasible. Define exact entropy, lifetime, use count, revocation-only scope, retry, encryption/key management and account-deletion behavior in a reviewed specification. |
| D11 | Retain a narrowly scoped capability after unconfirmed logout | **Open; do not silently retain** | A status/revoke-only proof is still a bearer-like secret. Retaining it could enable later reconciliation but changes the chosen local-clear expectation. Without it, a request that never arrived or a lost proof may be impossible to confirm; warn honestly. |
| D12 | Operation admission, idempotency, status and cleanup | **Open** | IDs correlate and deduplicate; they never authorize. Define record acceptance windows, immutable fingerprints, conflict handling, tombstones/epochs and retention. A deleted row or random ID alone does not stop a delayed old request from being accepted as new. |
| D13 | Admin CSRF and origin enforcement | **Open** | Choose a reviewed v2 replacement equivalent for the actual bearer and pre-auth flows; do not drop current checks. Define exact origins, missing/`null` Origin, proxy trust, browser and non-browser paths, request content types, preflight and logging. |
| D14 | Shared store, keys, operation capacity and recovery objectives | **Open** | Decide topology, storage semantics, availability, backup/restore, capacity, key generation/rotation, outage and incident handling after obtaining evidence. `SQLite` locally is not proof that all production workers share one database. |
| D15 | Legacy transition and security rollback | **Open; separately approved** | Old JWT/cookie clients, stale tabs, old workers, old signing keys, pre-upgrade families, rollback and expired/purged records need an explicit policy. Preserve player data and legitimate sessions where safely possible; do not invalidate them by assumption. |
| D16 | Cross-tab meaning of sign-out | **Open** | With memory-only sessions, tabs cannot assume a common bearer. Decide whether tabs create independent families and whether a user-initiated action ends one family or other named families. Cross-tab messages may signal invalidation but are untrusted and cannot alone prove server revocation. |
| D17 | WebSocket tickets and live sockets | **Separately gated A3** | Define family-bound issuance/handshake and live teardown later. An HTTP acknowledgement cannot claim ticket/socket revocation until A3's separately approved design and verification establish it. |
| D18 | Commit completion for external or multi-store effects | **Open** | A single SQLite transaction cannot atomically undo or fence an already completed provider call, push, socket send or other service. Require a reviewed durable intent/outbox, idempotency and reconciliation policy per effect; no blanket exactly-once claim. |
| D19 | Numeric TTLs, recovery horizon, session expiry and supported browsers | **Open** | Set against verified provider behavior, actual client devices, security requirements, abuse/retention limits and measured operations; this document intentionally invents no timings or availability target. |

### Why opaque instead of JWT, and what it does not solve

Opaque credentials make separation from the old JWT parser straightforward **only if** both old and new routes/workers enforce the boundary and tests prove rejection in both directions. Use cryptographically secure random secrets and store only an appropriate verifier/digest where feasible; exact algorithm and key lifecycle require review. Unlike a self-describing JWT, an opaque bearer requires an authoritative lookup for protected calls. Immediate revocation with a JWT also requires authoritative state or an equivalent fence, so a separate-key JWT would not remove the multi-worker and availability problems. Both kinds remain bearer credentials: whoever possesses one can use it unless additional binding is implemented.

An unavailable store must not be treated as an active session: respond with a retryable unavailable outcome and do not commit protected writes. Do not use a cached positive result to bypass revocation. This trade-off can interrupt play during store outages; agree availability and capacity targets before implementation.

## 4. Browser credential and proof lifecycle

| Browser state | Selected session-credential behavior | Limits and unresolved details |
|---|---|---|
| Initial sign-in | Only a successfully validated and locally current new-protocol response may place the game credential in memory. | Attempt must be registered/claimed/fenced server-side; response loss is not proof of failure. |
| Reload or document crash | Memory is lost; initiate a new game sign-in rather than reading a stored game bearer. | The previously issued server family can remain valid until confirmed revoked or expired. No claim of automatic revocation. User-facing interruption and any Hub SSO need real testing. |
| New tab | It does not inherit a persisted game bearer; initiate its own sign-in flow. | Whether a new tab creates an independent family and what sign-out does to other tabs are open. A browser document can be cloned in ways that copy tab storage; do not treat a tab-local marker as unique proof. |
| Browser restart or blocked/cleared storage | Start a fresh flow; do not resurrect a game bearer from local storage or assume an inaccessible server session is revoked. | Browser-specific tab restoration and any attempt-proof storage are unverified. Storage loss cannot identify a lost server operation by itself. |
| Access/renewal during active play | Keep any selected game access/renewal credentials only in the active document's memory. | Decide if a separate renewal credential exists and how expiry/suspension/replay work; do not silently keep a bearer in a background tab, worker, browser database or other alias while claiming it was cleared. |
| Sign-out | Capture the relevant family/attempt obligations; follow the selected clear-and-warning/lock-failure behavior. | An unavailable lock means no uncoordinated shared-state mutation. If outcome or clearing fails, report the specific uncertainty. A3 sockets and already in-flight actions remain separate. |

**OIDC redirect/handoff is not solved by memory-only storage.** Current whole-page navigation destroys the game document. A popup plus origin/source/state checks is a candidate to keep the initiating document and its proof alive; it can fail because of popup blockers, opener loss, cross-origin isolation, navigation or browser/device behavior. Do not silently fall back to persistent bearer or attempt-secret storage. If a popup callback transmits an authorization code, use an exact destination origin and validate both the sender origin and the expected window as well as state/attempt binding; neither origin nor window checks defeat a compromised same-origin script. The provider may send an authorization code and state in a callback URL; those must be short-lived and protected against logs, history, referrer and third-party content. Attempt secrets, session credentials and status/revocation capabilities must not be put in URLs or logs. Provider behavior and concrete redaction rules require verification.

`sessionStorage`, `localStorage` and IndexedDB remain JavaScript-accessible; shorter lifetime or client-side encryption with a key usable by the same compromised context is not an XSS boundary. An active same-origin script can operate as the player and may intercept credentials or usable proofs. A non-extractable cryptographic key can reduce value of a stolen token alone, but active XSS may still invoke signing/requests in the victim context. A sender-constrained design is an **unselected future option**, not a substitute for XSS prevention or a claim that Hub supports it. Prevent XSS with reviewed rendering, strict dependency/supply-chain controls, a tested content security policy and a restrictive deployment/origin layout; the actual running CSP and header policies have not been established.

## 5. Candidate server records and proof rules

These are **logical records**, not an authorized schema, storage choice or new migration.

| Record | Minimum conceptual fields | Authorization and lifecycle |
|---|---|---|
| Login attempt | Unique ID; immutable issuer/client/redirect binding, state and PKCE challenge binding, status, claim/fence version, deadline, proof verifier, resulting family reference only after issuance. | Registration must be durable before any redirect/exchange. State and IDs are not passwords. Status or cancellation requires the right scoped attempt proof. Exact creation, registration-retry and rate limits remain open. |
| Session family | Unpredictable family identity; immutable account/incarnation, status, issue/expiry limits, revocation fence and credential verifiers. | Only a valid game credential authenticates ordinary access. Account deletion, recreation or restore must not attach an old family to a different incarnation. How to tombstone deleted identities is open. |
| Refresh operation | Operation ID; family/predecessor binding, immutable request fingerprint, outcome and successor verifier if committed; no plaintext recoverable token. | A duplicate operation cannot rotate again or reveal the successor. A conflicting use of an ID fails. The operation ID is not authorization. |
| Cancellation/revocation | Target attempt/family, purpose, proof binding, terminal outcome and commit/fence evidence. | A B-attempt capability cannot revoke an unrelated A family; A's session bearer cannot cancel arbitrary B attempts. Separate records or equivalent authorization and results are required. |
| Admission/retention metadata | Approved acceptance epochs, expiry bounds, retention/tombstones and key versions. | Cleanup must not turn an old replay into a fresh valid operation. Exactly how to bound late registrations and maintain rejection after cleanup remains open. |

**Proof lifecycle to specify before implementation:** cryptographic random generation and collision handling; least-privilege scope; secure transit; which process holds a secret and for how long; verifier/digest protection; constant-time comparison where applicable; conflicting parameter handling; allowed replay versus rejected replay; expiry and clock boundaries; key rotation; account deletion and restore; cleanup against maximum accepted lifetime; log and error redaction; per-origin/account/IP abuse controls; and recovery if storage or proofs disappear. No numeric lifetime or algorithm is selected in this document.

A predecessor credential accepted after a refresh solely to **revoke** its family is a candidate, not approved. It must not be accepted for ordinary access or another rotation. A stolen predecessor could otherwise be used to deny service by revoking the family, so bound its use, lifetime, family, rate and audit behavior; decide whether the security/availability trade-off is acceptable. If the proof is unavailable or its request outcome remains uncertain, report that the successor may still be valid.

## 6. Operation states and failure matrix

All state and outcomes here are **proposed invariants**, not implementation evidence. A conditional local transaction/claim must be authoritative across *all* active workers; no remote provider call should hold a database write transaction.

### Login registration and callback

1. Create an unpredictable attempt identity and a separate proof; bind the attempt to the exact provider/client/redirect, state and PKCE challenge. Registration must be confirmed before redirect. An ID alone must not authorize a status request or cancellation.
2. Atomically transition `registered → exchange_claimed` once before calling Hub. Duplicate callback documents must not start a second exchange; conflicting inputs fail. A clone possessing the same complete proof is indistinguishable from the original without an additional reviewed mechanism.
3. After Hub succeeds and the ID token is validated, a single local transaction rechecks the claim, expiry, account/deletion state and cancellation fence, then commits account linking, family/credential verifier and immutable issuance outcome. Respond only after commit; do not return an issued credential from status or an ordinary retry.
4. A separately authorized cancellation races with issuance through the **same** authoritative fence. If cancellation commits first, a late worker cannot issue a locally valid family. If issuance commits first, cancel/revoke the linked family and report **issued then revoked**, not “never issued.” The provider's code consumption cannot be rolled back.

| Interruption | Required outcome / evidence |
|---|---|
| Registration response lost | Do not redirect based on an assumption. Idempotent registration using an authenticated, fixed fingerprint or bounded abandonment are alternatives; delayed registration must not revive an abandoned attempt. A missing local record or unauthenticated “not found” is not proof the request never arrived. |
| Crash after claim, before/during Hub exchange | Provider consumption is unknown. Do not automatically exchange the same code again. Fence/cancel the local attempt where authorized and possible, then start a fresh authorization; otherwise warn. |
| Hub exchange succeeds; game process crashes before local issuance commit | Treat the Hub code as possibly consumed and local issuance as unknown until authoritative state is read. No second exchange or silent session issuance. Cancel/fence the claimed attempt where authorized, or report the unresolved outcome; a fresh sign-in is a new attempt. |
| Local issuance commits; bearer response is lost | Status cannot return the bearer. With the matching attempt proof, cancellation can revoke the linked family **if confirmed**; if proof or response is lost, report uncertainty. Do not infer revocation from a new login. |
| Cancellation itself times out | The original cancellation may still commit. An authorized, idempotent status or retry design may confirm its recorded outcome without exposing a bearer; if neither response proves it, keep the result unknown and warn. Do not claim “not sent” from a timeout. |
| User chooses logout while A is visible and B is in flight | Preserve and separately process A's family revocation and B's attempt cancellation/family revocation. Report A confirmed/B unconfirmed, A unconfirmed/B confirmed, both confirmed, or both unconfirmed as appropriate; do not substitute one proof for another. |

### Refresh and family revocation

A refresh candidate must atomically verify the exact predecessor, family, account incarnation/status and deadlines; retire the predecessor; record the successor verifier/history and the immutable operation outcome. A duplicate of the same bound operation must not mint another successor; a distinct operation cannot rotate the retired predecessor. Return a successor only after commit. If its response is unknown, use an authorized family-revocation proof **only if the final design supports and still retains it**, then follow the chosen fresh-sign-in policy; otherwise warn. A revocation operation races against refresh in the same authoritative state, so the committed ordering determines the valid outcome.

Do not interpret a valid JSON `{ok:true}` as proof of a different action: response identity and operation binding must be verified. A process crash, HTTP timeout, malformed response or failed local storage can leave the result unknown. Do not automatically repeat non-idempotent actions such as grants.

## 7. Precise completion and revocation semantics

For a protected **database mutation covered by D05**, use one serialized authority and a single transaction that checks the current family/account authorization and commits the relevant write. The security linearization point is the commit:

- **Mutation commits first:** it may have taken effect. A later successful revocation does not undo it; audit/report based on durable outcome.
- **Revocation commits first:** the protected mutation's commit-time check must fail and the mutation must not commit.
- **Result unknown:** a timeout or missing acknowledgement is not a commit-order verdict. A plain immediate read may be stale while the original operation continues; require operation status/reconciliation before a safe retry.

This guarantee does not automatically extend to actions where authorization, write and revocation use different databases, old workers, a remote provider, background queues or other nontransactional effects. Such paths must either be brought under one authoritative fence or designed with durable intent, idempotency, ownership and reconciliation. If an external side effect has already happened, a database rollback cannot undo it. Prove the guarantees route by route; do not promise a universal atomic logout.

Protected reads may have begun before revocation and return afterward. Decide the read-side privacy policy, including discarding stale responses, clearing already-rendered admin data, browser storage failures and lost cross-tab messages. An HTTP revocation acknowledgement does not mean A3 tickets are unusable or sockets are disconnected. No change to existing game progress, commerce or live operations is authorized by this section.

## 8. Route, admin and origin coverage

| Surface | Current local source / risk | Candidate v2 acceptance requirement |
|---|---|---|
| Hub authorization and game callback | `server/src/routes/auth.ts`, `server/src/auth/oidc.ts`, `public/oidc-callback.html`; per-document state and no shared claim. | Registration, single claim, validated state/PKCE/provider identity, conditional issuance and redacted callback/handoff; test provider support. |
| `/api/auth/me`, refresh, logout, dev login | Cookie fallback and cookie writes/clears in current code. | Explicit new credential/proof only; no legacy cookie read/write; route-specific production restrictions for test login; all worker/store fences. |
| Character list, classes, create, profile, skills; NPC talk | `server/src/routes/characters.ts`, `server/src/routes/npc.ts`; shared `requireAccount` accepts cookie. | New protected boundary, account/character authorization and commit-time rechecks for covered writes. Include partial failures, duplicates and account deletion. |
| Admin tier, dashboard, players, inventory, grants, roles, settings, items, visual capture | Admin bearer and separate CSRF cookie/header; admin role and individual permission checks exist in source. | New explicit auth, equivalent reviewed anti-forgery defenses, role/permission recheck at relevant commit, durable action outcomes and privacy teardown; test delayed admin response and post-logout/changed-account views. Existing editor routing/unsaved-text failure remains open. |
| WebSocket ticket and socket traffic | `server/src/routes/ws-token.ts`, `server/src/ws/tokenStore.ts`, `server/src/ws/gameServer.ts`; short-lived in-process ticket, no family binding in inspected code. | **A3 design and authorization required** for issue, consume, racing revocation, status, existing sockets and multi-worker behavior. Do not claim A1 closes this. |
| Public health, public static assets and callback | Some routes are intentionally public; current client and Apache can be separately served. | Inventory each public exception and prevent token, attempt-proof, configuration or account leakage via cache, query, referrer and logs. Actual proxy topology must be verified. |

### Local HTTP registration inventory

The following inventory was checked against `server/src/routes/index.ts` in the local dirty worktree. It identifies registered routes, not verified end-to-end authorization or production deployment. Each v2 route and public exception still needs an explicit owner, threat review and test; dynamic WebSocket messages, static serving, proxy routes, and Hub routes are outside this HTTP router inventory.

- **Public liveness/count:** `GET /api/health`, `GET /api/online-count`.
- **Authentication:** `GET /api/auth/login-url`; `POST /api/auth/oidc/callback`, `/api/auth/dev-login`, `/api/auth/refresh`, `/api/auth/logout`; `GET /api/auth/me`. Public pre-auth entry points must still enforce the applicable attempt/proof policy; production restrictions for dev login are not established by listing it.
- **Account/character:** `GET /api/characters`, `/api/classes`, `/api/characters/:characterId/profile`; `POST /api/characters`, `/api/characters/:characterId/skills/:skillKey/unlock`, `/api/npc/talk`. These handlers call `requireAccount` in inspected local source; individual resource and commit-time protections still require review.
- **Socket handoff:** `GET /api/ws-token`; the live handshake and game messages require their own A3 inventory and controls.
- **Admin:** `POST /api/admin/visual-capture`; `GET /api/admin/tier`, `/api/admin/overview`, `/api/admin/health`, `/api/admin/zones/status`, `/api/admin/players`, `/api/admin/players/:accountId`, `/api/admin/audit`, `/api/admin/audit/:auditId`, `/api/admin/settings`, `/api/admin/roles`, `/api/admin/roles/assignments/:accountId`, `/api/admin/admin-users`; `POST /api/admin/players/:accountId/status`, `/api/admin/players/:accountId/grant-item`, `/api/admin/players/:accountId/adjust`, `/api/admin/players/:accountId/teleport`, `/api/admin/players/:accountId/kick`, `/api/admin/inventory/:instanceId`, `/api/admin/step-up`; `PUT /api/admin/settings`, `/api/admin/roles/:roleKey`, `/api/admin/roles/assignments/:accountId`.
- **Admin items:** `GET /api/admin/items/meta`, `/api/admin/items`, `/api/admin/items/:itemId`; `POST /api/admin/items`, `/api/admin/items/:itemId/duplicate`, `/api/admin/items/:itemId/restore`; `PUT /api/admin/items/:itemId`; `DELETE /api/admin/items/:itemId`.

Admin handlers and their per-action permissions, step-up replay handling, ordering of checks, and effects must be verified individually. In particular, teleport, kick, visual capture and NPC responses can involve effects outside one database transaction and cannot inherit D05 automatically.

For admin/browser state changes, evaluate a **session-bound synchronizer token in an explicit header** as one candidate, plus strict content-type handling, exact-origin and Fetch Metadata policy, and a separately authenticated non-browser-client path. A synchronizer token need not be a cookie, but its binding, lifecycle and the protected session must be specified. It is not permission to remove existing admin CSRF checks. CORS, Origin validation and authorization have different purposes; CORS alone does not prevent simple form requests and an Origin header can be spoofed by non-browser clients. Same-origin XSS can defeat CSRF mechanisms.

## 9. Threat scenarios and verification

| Threat / failure | Attacker or fault | Candidate mitigation | Verification still required |
|---|---|---|---|
| Delayed legacy cookie | Slow old response or old tab overwrites/clears cookie after new login. | New credentials and every v2 route ignore legacy cookies; new credential is rejected by legacy verifier/workers. | Real browser delayed-header tests, mixed old/new workers and routes, cache/proxy behavior. |
| Stolen game bearer | XSS, extension, logs, device malware or network endpoint compromise obtains a token. | Memory-only reduces persistence; narrow expiry, authoritative revocation and redaction limit some exposure. | Prove no bearer in URLs/logs/storage; assess device threat, TLS, expiry, incident response. Active XSS can act as the user. |
| Active same-origin XSS | Malicious script in game/admin context reads/uses in-memory secrets or drives requests. | Prevent injection; contextual output encoding, safe DOM, tested CSP, dependency and origin isolation, privilege separation. | Audit actual sinks and data sources, headers and dependencies; do not claim XSS was found or eliminated from source references alone. |
| Same-site sibling or cross-site form | Attacker hosts a page on another origin and triggers cookie/ambient requests. | V2 ignores cookies, explicit proof, reviewed anti-CSRF/origin/content-type controls; protect legacy separately until retired. | Test exact and sibling origins, simple forms, preflights, `null`/missing Origin and non-browser policy. Current topology remains unknown. |
| Cloned callback/replayed code | Multiple documents contain the same state/verifier/proof. | Single authoritative exchange claim and issuance fence. | Two browser contexts, multiple workers, late provider response and crash tests; no claim to distinguish identical clones. |
| Lost registration/issuance/refresh response | Network failure, timeout, malformed response or server crash. | Immutable operation outcomes; scoped status/cancel proof; conservative fresh sign-in and honest warning. | Fault injection at every transaction/provider boundary; verify no status endpoint returns a credential. |
| Operation-ID or proof replay | Attacker guesses/reuses IDs or tries conflicting parameters. | Cryptographic proof and immutable binding, least privilege, no ID-only authorization, durable replay/cleanup policy. | Guessing/conflict, expiry, tombstone/epoch, key rotation, stale predecessor and cleanup tests. |
| Account deletion, restore or recreation | Old family or pending attempt attaches to a recreated or restored account. | Bind immutable account incarnation and explicit deletion/cancellation policy. | Deletion/recreation, restore, provider-link and stale attempt tests; retention/legal policy review. |
| Concurrent revocation and mutation | Request authorized just before sign-out commits after it. | D05 same-authority commit fence for covered database changes. | Pause immediately before write/commit across workers; prove both orderings and no partial state. External effects need separate tests. |
| Old worker / rollback | Worker ignores new family fence or accepts new token via old route. | Isolated trust/keys or formats, strict routing and coordinated transition. | Mixed-version negative tests, old tabs, configuration drift, rollback and exact serving-version evidence before approval. |
| Shared-store outage or saturation | Store unavailable, slow, inconsistent or throttled. | Fail closed; bound operation creation and lifecycle; monitor without logging credentials. | Multi-worker failure/restart/load tests and agreed latency, capacity, recovery and outage behavior. |
| Forged admin success / repeated action | Lost response, proxy fallback or delayed server work; retry may duplicate grant. | Bound operation acknowledgement and durable idempotency/reconciliation; warn until authoritative result. | Fail after dispatch, delayed commit, malformed/wrong-target response, duplicate and cross-tab tests. Current warning alone does not prevent a retry. |
| WebSocket after logout | Ticket issued before revocation or a live socket remains. | A3 family-aware ticket and teardown design. | Separately authorized issue/handshake/race/multi-worker/socket tests. |

Compromised server/host administrators, malicious browser extensions and an attacker with full device control can bypass many application controls; incident response, key rotation, device protection and operational access reviews are needed. The register does not claim to prevent those compromises.

## 10. Design acceptance and launch gates

Before freezing a protocol specification:

1. Resolve D08–D19 and the unanswered details of D01–D07; record decisions, affected clients and visible sign-in/recovery behavior. Confirm whether browser handoff and OIDC/provider nonce/code constraints actually work.
2. Produce complete state/sequence diagrams and invariants for registration, cancellation, issuance, refresh, logout A/B and store cleanup; threat-model proofs, abuse limits, key rotation, storage loss and deletion/restore. Independently review assumptions and contradictions.
3. Verify the actual Alpha client/API/proxy/cookie and worker/store topology using authorized read-only evidence; identify untrusted same-origin assets and necessary origin/security headers. Do not read or record secrets or player/payment data.
4. Define exact tests for every failure boundary and route, including independent concurrent processes, conflicting operations, late workers, token theft/replay, malformed status/acknowledgements and browser popup/redirect compatibility.
5. Agree a separate legacy-session transition, approved data/schema migration and rollback/recovery strategy before changing any production state. A rollback to old code may restore the old security defect.
6. Treat A2 exact-commit promotion, A3 WebSocket security, complete village/multiplayer journeys, catalog retirement and the commerce gates as still open. A1 design acceptance alone authorizes none of them.

## 11. Sources and records

- Existing local design/evidence: `reports/a1-cookie-independent-protocol-candidate.md`, `reports/a1-auth-recovery-design.md`, `reports/a1-session-security-implementation.md`, `reports/a2-alpha-release-design.md`, `reports/paws-and-parcels-professional-game-and-commerce-audit.md`.
- Game source: `src/ui/LoginOverlay.ts`, `src/net/sessionRefresh.ts`, `src/net/authCoordination.ts`, `src/admin/api.ts`, `public/oidc-callback.html`, `server/src/auth/`, `server/src/middleware/`, `server/src/routes/`, `server/src/db/connection.ts` and `server/src/ws/`.
- [OWASP HTML5 Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html): browser storage and script exposure; [OWASP CSRF Prevention Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html): CSRF, origin and defense-in-depth considerations.
- [MDN `sessionStorage`](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage): tab scoping, reload and opener-copy behavior. Actual supported browsers must still be tested.
- [RFC 9700: OAuth 2.0 Security Best Current Practice](https://www.rfc-editor.org/rfc/rfc9700.html): OAuth PKCE and refresh-token security, where applicable. [RFC 9449: DPoP](https://www.rfc-editor.org/rfc/rfc9449.html): sender-constraining and its active-XSS limitations. Neither document proves the game's separate session protocol or the Hub provider supports a given feature.

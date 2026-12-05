# A1 — Authoritative store and commit-fence candidate

**Status:** Design candidate with a limited synthetic local probe; not a chosen store, implementation specification, migration authorization, operational configuration, production proof or release approval. This document does not establish Alpha's actual workers, database location, filesystem, settings, backups or serving revision. No game or production data was touched by the probe.

## 1. The selected requirement

For a protected database write, the owner selected session reauthorization in the same transaction and commit ordering as revocation: if revocation commits first, the later write must not commit; if the write commits first, it may already have happened when sign-out is confirmed. Include account/character ownership, status, current permissions, the protected write and required audit/idempotency outcomes in the relevant atomicity analysis. External actions and WebSocket teardown have separate requirements and cannot be claimed from this transaction.

A transaction by itself is not enough. An ordinary snapshot read can observe `active`, allow revocation to commit elsewhere and still commit a later write. Both operations must contend on a common authoritative serialization mechanism **held through commit**, with all serving paths using it. The SQLite candidate below uses SQLite's database-wide writer serialization, not a row lock. This is a conditional design argument backed by a small local probe, **not proof of the game implementation or all deployment environments**.

## 2. Candidate deployment boundary

For evaluation only, assume:

1. Every new-protocol API and game worker uses the **same one authoritative SQLite database on supported local storage on one host**, and all relevant game data, session/attempt state, account status, role/permission state, audit and idempotency outcomes participating in a transaction are in that same database. There are no separately writable replicas or old processes serving protected traffic outside this rule.
2. Each connection enables and verifies foreign keys and an agreed busy timeout; the evaluation setup uses WAL and `synchronous=FULL` on each connection. WAL needs shared memory among processes on the same host and is not a multi-host network-filesystem solution. It permits readers concurrently but only one writer. Actual journal mode, synchronization and filesystem durability must be measured and verified; these settings are **not approved production configuration changes**.
3. Any failure to reach or validate the authority fails closed. A confirmed lock failure before the protected transaction executes means that transaction did not commit; if the database becomes unavailable or an acknowledgement is lost after dispatch, the commit outcome may be unknown. Avoid automatic replay without an authorized durable outcome. Writes are short and never wait on a network call or a human while holding the writer lock. Single-writer contention can interrupt gameplay and admin work; capacity, tail latency and availability targets are open.
4. New trust boundary and credential verification isolate old cookies/JWTs and old routes; mixed workers, stale clients and rollout/drain rules are separately designed and tested. All other production prerequisites—including A2 promotion—still apply.

Current local `server/src/db/connection.ts` opens a synchronous SQLite connection per process, enables foreign keys and a busy timeout. It does **not** establish that Alpha workers use one shared file or that WAL/FULL or the required filesystem conditions are in force. Existing `server/src/auth/sessionRevocation.ts` uses `BEGIN IMMEDIATE` for a refresh claim, but character creation and skill authorization currently precede later model transactions (`server/src/routes/characters.ts`, `server/src/models/Character.ts`). Admin permission checks can precede the write, and a grant's audit may follow its model transaction (`server/src/routes/admin/legacy.ts`); step-up replay tracking is process-local (`server/src/auth/adminHardening.ts`). `GET /api/ws-token` writes the last-played character after an entry check. These are local source observations, not proof of current production behavior or that any of these paths satisfies D05.

## 3. Illustrative transaction contract

Names below are conceptual placeholders, **not an authorized schema or drop-in SQL**. Use a reviewed driver-level transaction API and parameter binding. Ensure operations inside the critical region perform only local, bounded work and cannot asynchronously yield while the connection is reused by an unrelated request.

### Protected mutation

```sql
BEGIN IMMEDIATE;  -- obtains the shared database writer slot, or fails/busy
-- Read current family/credential verifier state and account incarnation/status.
-- Verify explicit new-protocol bearer, family active, credential/operation scope.
-- Verify current ownership and required roles/permissions; reject if absent.
-- Check the agreed time/expiry policy using an authoritative clock.
-- If any check fails: ROLLBACK and return a bound denial; do not apply the write.
-- Check operation authorization, existing immutable fingerprint and outcome.
-- If same id + same fingerprint already terminal: return the scoped outcome;
-- if same id + different fingerprint: reject. An ID alone grants no access.
-- Apply protected DB mutation; insert required audit and operation outcome.
COMMIT;           -- only after all checks and writes succeed
```

### Family revocation

```sql
BEGIN IMMEDIATE;  -- competes for the same writer slot
-- Verify the exact family and a currently allowed, purpose-bound revocation proof.
-- An operation ID alone is not authorization; reject conflicting fingerprint.
-- Mark family revoked and durably record the bound revocation outcome.
COMMIT;
```

If the mutation has the writer slot first, its commit occurs before the revocation transaction can commit. If the revocation has it first and commits, the mutation obtains the slot afterward, reads `revoked` and rolls back. Suspension, role/permission changes, ownership changes and credential retirement must also use this authority and writer ordering, with the effective permission derived from current assignments and policy rather than a stale positive cache. Any required single-use step-up consumption needs the same authority/atomicity. This argument assumes no bypass worker or side channel, no uncommitted effects exposed externally, all relevant authority is in the same transaction and successful durable commits have the configured semantics. Rollback, busy, process failure and unknown acknowledgements require explicit handling.

**Expiry is a separate unresolved semantic.** A check at time `t` just before `COMMIT` does not prove the credential remained unexpired through the exact physical commit instant. A time source can move, the process can pause, and commits may take time. Select an enforceable rule and tests; do not describe an early check as strict expiration-at-commit. The selected *revocation-order* rule still requires the shared fence. The timing policy, max transaction duration, clock rollback and behavior at boundary are not approved.

### Attempt claim, cancellation, issuance and refresh

- Admission uniqueness, registration and pre-registration cancellation tombstones serialize on the same store; copied state or PKCE challenge bindings must not be minted under a second attempt while an old provider code could be accepted. The binding horizon and provider S256 enforcement are unverified blockers. Code TTL alone is insufficient if the original authorization request can be opened later; either bound provider acceptance of that request and the subsequent code or retain/restrict bindings under another reviewed scheme. `registered → exchange_claimed` is a conditional single-winner transaction, and a claimed attempt never returns to `registered` on a crash or timeout. A provider call must occur **after** that claim commits and outside the write transaction.
- A returning worker starts another immediate transaction, rechecks its exact claim generation, attempt deadline, cancellation, account/incarnation/deletion state and linked operation, and atomically records family/credential verifier and issuance outcome. An unapproved deletion-fence candidate compares the attempt's authoritative admission order with the resolved issuer/subject's last-deletion order; merely seeing the current recreated account cannot establish whether the attempt predates deletion. A cancellation that commits first makes this later issuance fail. If issuance commits first, separate scoped cancellation may revoke only the linked family; report it revoked only after confirmed commit.
- Refresh verifies the exact predecessor, family, status and deadline; retires predecessor, creates successor verifier and operation outcome in one transaction. A duplicate bound operation cannot rotate again. A lost response remains unknown and a status endpoint cannot return the bearer. Proof lifecycle and recovery are not settled by this pseudocode.
- Do not introduce nested `BEGIN` inside existing model transactions, or a separate DB/connection whose transaction bypasses the fence. Define a deliberate transaction owner that passes the same connection through every protected mutation, auditing and permission check. Map and test each call site first.

## 4. Local synthetic probe — what was and was not shown

A custom Python `sqlite3` probe ran on 2026-12-04 using Python 3.13.16 and SQLite 3.53.1, on this Windows machine. It created new synthetic databases under the private work folder, used WAL plus `synchronous=FULL`, separate local OS processes/connections and `BEGIN IMMEDIATE`; it did **not** run the game's Node/SQLite code, inspect or change Alpha, use any player records, test the network, or run the destructive project fixtures.

| Experiment | Observed result after reopening the synthetic file |
|---|---|
| Revocation transaction acquired the writer first; mutation process attempted while it held the lock. | Revocation committed; mutation read revoked and was denied. Value stayed 0 and audit count stayed 0. |
| Mutation transaction acquired the writer first; revocation process attempted while it held the lock. | Mutation and audit committed; revocation then committed. Value was 1, audit count was 1, family ended revoked. |
| A writer held the lock while another used a short SQLite timeout. | The contender received `database is locked`; no mutation or audit committed. |
| A worker exited abruptly after uncommitted family/value/audit writes. | On reopening, uncommitted changes were absent and the original active family/value/audit state remained. This is process-crash evidence only, not an OS crash or power-loss test. |
| A snapshot was taken before a later revocation. | The live synthetic file showed revoked; the earlier backup still showed active. Restoring an old snapshot without an independent fence could resurrect the session. No restore or invalidation was performed. |

The experiment demonstrates these controlled examples on one machine, not statistical coverage, game integration, fairness or performance. It does not test actual Node `DatabaseSync`, authorization logic, ownership, permission changes, deadlines, transaction retries, multiple hosts, OS/power failure, real backup/restore, filesystem fault injection, failover, network partitions, or a serving Alpha process. Its intermediate script and synthetic databases are in the private work folder; no project data was modified. Detailed experiment output is in the conversation tool record; this table is the retained summary.

## 5. Failure handling, backup and anti-resurrection

- **Locks/outages:** treat an unavailable, locked or corrupt authority as unavailable, not as permission to continue. A rejection known to occur before dispatch differs from an unknown result after dispatch. Durable scoped outcome lookup may resolve a write; otherwise do not promise that retry is safe. Bound concurrency and measure lock starvation and `SQLITE_BUSY` rates. Alert without logging bearers, proofs or player data.
- **Worker crash:** SQLite can roll back an uncommitted local transaction under supported conditions, but provider calls, email, socket messages or other remote side effects are outside it. Design operation records, idempotency and recovery for each effect; no generic exactly-once guarantee.
- **Database restore:** an old backup can restore a revoked family, completed/consumed operation or old account incarnation. The recovery model must also prevent an old Hub code from being redeemed through a fresh admission with cloned bindings; merely rejecting an old ticket epoch does not establish that. An **unapproved candidate** is an independent, non-rolled-back security epoch that is checked at a controlled restore boundary: stop and fence *all* old workers, compare authoritative epochs, keep the restored system fail-closed until an approved recovery plan reconciles or invalidates affected identities and operations, then allow only workers enforcing the new epoch. A runtime comparison by itself is not an atomic distributed transaction and cannot safely repair a split-brain deployment. Verify durability, access control, stale worker exclusion and interrupted recovery. Another option is a separately approved explicit invalidation/reconciliation procedure. Both can interrupt or require sign-in and require owner approval; neither is implemented.
- **Code rollback:** old workers might accept legacy cookies or ignore the new fence even when the restored DB is current. Rollback needs an explicitly reviewed security plan, exact-commit and routing/worker gates. Isolation of new credentials does not revoke legacy sessions. Do not deploy an old worker as a presumed safe rollback.
- **External and multi-store effects:** an SQLite commit cannot atomically reverse a Hub call or a previously emitted socket action. An outbox, downstream idempotency and reconciliation are possible candidates, with individual authorization and failure analysis; if the effect and revocation cannot share a common fence, do not claim D05 automatically covers it. Backups also need business-operation reconciliation to avoid replaying effects whose outcome records were lost.

## 6. Required evidence before accepting this model

1. Authorized read-only assessment of the actual Alpha topology, storage medium, all workers and routing, DB versions, settings and supportable backup/restore process—without disclosing secrets or player data. Determine whether one SQLite authority can meet availability, throughput and recovery objectives; no assumption that Alpha fits this candidate.
2. Implement no production changes from this document. Before any separately authorized implementation, independently review schema, transaction ownership, authority and threat model, precise expiry semantics, consistency/isolation and durable operation outcomes.
3. Against the actual candidate implementation in isolated data, run independent-process tests for both orderings and pauses between authorization and commit; account suspension/deletion, ownership and role changes, callback cancellation/late worker, refresh/rotation, duplicate operation fingerprints, forced busy/outage, crash before/after commit, worker restart and expected acknowledgements. Test resource routes and DB writes behind socket messages too.
4. Test supported filesystem and actual Node SQLite runtime behavior, crash and storage faults, backups and rehearsed restore with old workers fenced. Measure contention under realistic load; a single-process in-memory test does not establish multi-worker safety.
5. Produce and separately approve legacy-session transition, restore anti-resurrection, A2 exact-commit rollout and rollback, and A3 ticket/socket remediation; do not infer approval from a successful test.

## 7. Primary references

- [SQLite isolation and `BEGIN IMMEDIATE`](https://www.sqlite.org/isolation.html).
- [SQLite write-ahead logging and its limitations](https://www.sqlite.org/wal.html).
- [SQLite `synchronous` settings and durability](https://www.sqlite.org/pragma.html#pragma_synchronous).
- The current decision register and handoff design: `reports/a1-protocol-decisions-and-threat-model.md`, `reports/a1-oidc-handoff-and-proof-lifecycle-candidate.md`.

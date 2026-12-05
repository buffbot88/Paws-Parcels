/**
 * A short same-origin lock for ordering explicit user intents. It never owns
 * bearer tokens or cookies. Cookie-changing requests still require the
 * separate paws.auth.session.v1 lock.
 */
export const AUTH_INTENT_LOCK = "paws.auth.intent.v1";
export const AUTH_INTENT_KEY = "paws.auth.intent.v1";
const WAIT_MS = 15_000;
const RECEIPT_LIMIT = 128;

export type AuthIntentKind = "login" | "logout";
export type AuthIntentOutcome = "confirmed" | "unconfirmed" | "local_failed" | "superseded";
export interface AuthIntentReceipt {
  id: string;
  kind: AuthIntentKind;
  sequence: number;
  /** The committed session shown to the person, not a pending login attempt. */
  targetSession: string | null;
  logoutFence: string;
  status: "registered" | "sending" | "completed";
  outcome: AuthIntentOutcome | null;
}
export interface AuthIntentRecord {
  version: 1;
  sequence: number;
  logoutFence: string;
  latest: AuthIntentReceipt | null;
  receipts: AuthIntentReceipt[];
}

export class AuthIntentError extends Error {
  constructor(message: string) { super(message); this.name = "AuthIntentError"; }
}

/** The caller must look up this same ID; it must not mint a replacement. */
export class AuthIntentIndeterminate extends AuthIntentError {
  constructor(public readonly operationId: string) {
    super("The authentication intent write could not be confirmed. Resolve this operation before retrying.");
    this.name = "AuthIntentIndeterminate";
  }
}

function id(): string {
  if (typeof globalThis.crypto?.randomUUID !== "function") {
    throw new AuthIntentError("This browser cannot create a secure authentication operation.");
  }
  return globalThis.crypto.randomUUID();
}

function validReceipt(value: unknown): value is AuthIntentReceipt {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && item.id.length > 0 &&
    (item.kind === "login" || item.kind === "logout") &&
    Number.isSafeInteger(item.sequence) && Number(item.sequence) > 0 &&
    (item.targetSession === null || (typeof item.targetSession === "string" && item.targetSession.length > 0)) &&
    typeof item.logoutFence === "string" && item.logoutFence.length > 0 &&
    (item.status === "registered" || item.status === "sending" || item.status === "completed") &&
    (item.status === "completed"
      ? item.outcome === "confirmed" || item.outcome === "unconfirmed" || item.outcome === "local_failed" || item.outcome === "superseded"
      : item.outcome === null);
}

/** Read only: a missing record is distinct from an invalid or blocked one. */
export function readAuthIntent(): AuthIntentRecord | null {
  let raw: string | null;
  try { raw = window.localStorage.getItem(AUTH_INTENT_KEY); }
  catch { throw new AuthIntentError("Shared authentication state is unavailable."); }
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (value.version !== 1 || !Number.isSafeInteger(value.sequence) || Number(value.sequence) < 1 ||
        typeof value.logoutFence !== "string" || !value.logoutFence || !Array.isArray(value.receipts) ||
        value.receipts.length < 1 || value.receipts.length > RECEIPT_LIMIT || !value.receipts.every(validReceipt) ||
        !validReceipt(value.latest)) throw new Error("invalid record");
    const receipts = value.receipts as AuthIntentReceipt[];
    const last = receipts[receipts.length - 1];
    const uniqueIds = new Set(receipts.map((item) => item.id));
    const seenFences = new Set<string>();
    if (uniqueIds.size !== receipts.length || receipts.length !== Math.min(Number(value.sequence), RECEIPT_LIMIT) ||
        last?.sequence !== value.sequence ||
        JSON.stringify(last) !== JSON.stringify(value.latest) || last?.logoutFence !== value.logoutFence ||
        receipts.some((item, index) => {
          if (item.kind === "logout" && seenFences.has(item.logoutFence)) return true;
          seenFences.add(item.logoutFence);
          if (index === 0) return false; // an earlier prefix may have been pruned
          const previous = receipts[index - 1];
          return previous === undefined || item.sequence !== previous.sequence + 1 ||
            (item.kind === "login" && item.logoutFence !== previous.logoutFence) ||
            (item.kind === "logout" && item.logoutFence === previous.logoutFence);
        })) {
      throw new Error("inconsistent record");
    }
    return value as unknown as AuthIntentRecord;
  } catch { throw new AuthIntentError("Shared authentication state is invalid. Sign-in cannot continue safely."); }
}

/**
 * Serialize a short state operation, never a fetch or a wait for the main auth
 * lock. Auth operations may acquire this lock briefly while holding auth lock;
 * this callback must not acquire auth lock or a circular wait could result.
 */
async function withAuthIntentLock<T>(operation: () => T): Promise<T> {
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    throw new AuthIntentError("This browser cannot coordinate secure authentication across tabs.");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), WAIT_MS);
  try {
    return await navigator.locks.request(AUTH_INTENT_LOCK, { mode: "exclusive", signal: controller.signal }, () => {
      clearTimeout(timeout);
      return operation();
    });
  } catch (error) {
    if (controller.signal.aborted) throw new AuthIntentError("Another tab did not finish registering authentication. Please retry.");
    throw error;
  } finally { clearTimeout(timeout); }
}

/**
 * Register one new explicit operation in one localStorage write. Retain the
 * returned ID for all retries; use receipt lookup rather than this function
 * to retry. An indeterminate write error includes that same ID. Retention is
 * bounded, so a pruned or unknown retry must fail closed.
 */
export async function registerNewAuthIntent(kind: AuthIntentKind, targetSession: string | null): Promise<AuthIntentReceipt> {
  if ((kind !== "login" && kind !== "logout") || (targetSession !== null && (typeof targetSession !== "string" || !targetSession))) {
    throw new AuthIntentError("Invalid authentication operation.");
  }
  // IDs for new operations are generated here; retries may only look up an
  // existing ID and cannot accidentally re-register a pruned operation.
  const operationId = id();
  return withAuthIntentLock(() => {
    const existing = readAuthIntent();
    if (existing?.receipts.some((receipt) => receipt.id === operationId)) throw new AuthIntentError("Authentication operation ID collision.");
    const sequence = (existing?.sequence ?? 0) + 1;
    if (!Number.isSafeInteger(sequence)) throw new AuthIntentError("Authentication operation history is full.");
    if (existing && existing.receipts.length >= RECEIPT_LIMIT && existing.receipts[0]?.status !== "completed") {
      throw new AuthIntentError("Authentication operation history is full while an earlier request remains unresolved.");
    }
    // The first operation establishes a non-null baseline. Integration must
    // bind legacy sessions to that baseline under both locks; only a logout
    // advances it thereafter.
    const fence = kind === "logout" ? id() : existing?.logoutFence ?? id();
    if (kind === "logout" && existing?.receipts.some((receipt) => receipt.logoutFence === fence)) {
      throw new AuthIntentError("Authentication fence collision.");
    }
    const receipt: AuthIntentReceipt = {
      id: operationId, kind, sequence, targetSession, logoutFence: fence,
      status: "registered", outcome: null,
    };
    const record: AuthIntentRecord = {
      version: 1, sequence, logoutFence: fence, latest: receipt,
      receipts: [...(existing?.receipts ?? []), receipt].slice(-RECEIPT_LIMIT),
    };
    try {
      const serialized = JSON.stringify(record);
      window.localStorage.setItem(AUTH_INTENT_KEY, serialized);
      if (window.localStorage.getItem(AUTH_INTENT_KEY) !== serialized) throw new Error("write did not persist");
    } catch { throw new AuthIntentIndeterminate(operationId); }
    return receipt;
  });
}

/** A retry lookup cannot silently create or reorder an expired operation. */
export async function findAuthIntentReceipt(operationId: string): Promise<AuthIntentReceipt | null> {
  return withAuthIntentLock(() => readAuthIntent()?.receipts.find((receipt) => receipt.id === operationId) ?? null);
}

function persistReceiptUpdate(record: AuthIntentRecord, updated: AuthIntentReceipt): void {
  const receipts = record.receipts.map((receipt) => receipt.id === updated.id ? updated : receipt);
  const latest = record.latest?.id === updated.id ? updated : record.latest;
  const serialized = JSON.stringify({ ...record, receipts, latest });
  try {
    window.localStorage.setItem(AUTH_INTENT_KEY, serialized);
    if (window.localStorage.getItem(AUTH_INTENT_KEY) !== serialized) throw new Error("write did not persist");
  } catch { throw new AuthIntentIndeterminate(updated.id); }
}

/**
 * Mark a request as sent before issuing it. This receipt is NOT permission to
 * send: the caller must hold the auth lock and separately verify its target,
 * the current session and intent before sending. If a process dies after this
 * point, a retry cannot assume the server did not apply the request.
 */
export async function markAuthIntentSending(operationId: string): Promise<AuthIntentReceipt> {
  return withAuthIntentLock(() => {
    const record = readAuthIntent();
    const receipt = record?.receipts.find((entry) => entry.id === operationId);
    if (!record || !receipt) throw new AuthIntentError("The authentication operation is unknown or expired.");
    if (receipt.status === "sending") throw new AuthIntentError("The previous authentication request may have been sent; its outcome is unknown.");
    if (receipt.status === "completed") return receipt;
    if (record.latest?.id !== operationId) {
      const superseded: AuthIntentReceipt = { ...receipt, status: "completed", outcome: "superseded" };
      persistReceiptUpdate(record, superseded);
      return superseded;
    }
    const updated: AuthIntentReceipt = { ...receipt, status: "sending" };
    persistReceiptUpdate(record, updated);
    return updated;
  });
}

/** Store a terminal outcome; never rewrite an already recorded result. */
export async function completeAuthIntent(operationId: string, outcome: AuthIntentOutcome): Promise<AuthIntentReceipt> {
  if (outcome !== "confirmed" && outcome !== "unconfirmed" && outcome !== "local_failed" && outcome !== "superseded") {
    throw new AuthIntentError("Invalid authentication outcome.");
  }
  return withAuthIntentLock(() => {
    const record = readAuthIntent();
    const receipt = record?.receipts.find((entry) => entry.id === operationId);
    if (!record || !receipt) throw new AuthIntentError("The authentication operation is unknown or expired.");
    if (receipt.status === "completed") {
      if (receipt.outcome !== outcome) throw new AuthIntentError("The authentication outcome has already been recorded.");
      return receipt;
    }
    if (receipt.status === "registered" && outcome !== "superseded" && outcome !== "local_failed") {
      throw new AuthIntentError("The authentication request was not marked as sent.");
    }
    if (receipt.status === "sending" && outcome === "superseded") {
      throw new AuthIntentError("A sent authentication request may still have taken effect.");
    }
    const updated: AuthIntentReceipt = { ...receipt, status: "completed", outcome };
    persistReceiptUpdate(record, updated);
    return updated;
  });
}

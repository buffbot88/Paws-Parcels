/** One same-origin lock covers session storage and cookie-changing auth requests. */
export const AUTH_SESSION_LOCK = "paws.auth.session.v1";
const LOCK_WAIT_MS = 15_000;

export class AuthCoordinationUnavailable extends Error {
  constructor(message = "This browser cannot coordinate secure sign-in across tabs.") {
    super(message);
    this.name = "AuthCoordinationUnavailable";
  }
}

export class AuthCoordinationBusy extends AuthCoordinationUnavailable {
  constructor() {
    super("Another tab did not finish its authentication request. Please try again.");
    this.name = "AuthCoordinationBusy";
  }
}

/** Shared, writable storage is required for coordinating sessions across tabs. */
function requireSharedStorage(): void {
  try {
    const storage = window.localStorage;
    const probe = `paws.auth.probe.${Date.now()}.${Math.random()}`;
    storage.setItem(probe, "1");
    if (storage.getItem(probe) !== "1") throw new Error("storage write did not persist");
    storage.removeItem(probe);
  } catch {
    throw new AuthCoordinationUnavailable("This browser blocks the shared storage needed for secure sign-in.");
  }
}

/** Fail closed if the browser cannot provide a cross-tab lock. */
export async function withAuthSessionLock<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof navigator === "undefined" || typeof navigator.locks?.request !== "function") {
    throw new AuthCoordinationUnavailable();
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), LOCK_WAIT_MS);
  try {
    return await navigator.locks.request(AUTH_SESSION_LOCK, { mode: "exclusive", signal: controller.signal }, async () => {
      clearTimeout(timeout);
      requireSharedStorage();
      return operation();
    });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new AuthCoordinationBusy();
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

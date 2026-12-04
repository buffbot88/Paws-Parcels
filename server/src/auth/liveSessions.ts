/** Lets logout close WebSocket sessions without the auth route importing the game server. */
let disconnectAccount: (accountId: number) => void = () => {};

/** Register the live-session closer once the game server exists. */
export function bindLiveSessionDisconnect(fn: (accountId: number) => void): void {
  disconnectAccount = fn;
}

/** Close every in-memory socket for this account. No-op until the server binds. */
export function disconnectAccountSessions(accountId: number): void {
  disconnectAccount(accountId);
}

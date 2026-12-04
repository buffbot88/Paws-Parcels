import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

/**
 * Write a consistent snapshot of a live SQLite file.
 * Uses the node:sqlite backup API so a concurrent writer cannot tear a page.
 */
export async function backupDatabase(sourcePath: string, destinationPath: string): Promise<void> {
  const source = resolve(sourcePath);
  const destination = resolve(destinationPath);
  if (source === destination) throw new Error("backup destination must be a different file");
  mkdirSync(dirname(destination), { recursive: true });
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, destination);
  } finally {
    db.close();
  }
  assertBackupIntact(destination);
}

/** Reject a snapshot SQLite itself does not consider intact. */
export function assertBackupIntact(backupPath: string): void {
  const db = new DatabaseSync(resolve(backupPath), { readOnly: true });
  try {
    const row = db.prepare("PRAGMA integrity_check").get() as { integrity_check?: string } | undefined;
    if (row?.integrity_check !== "ok") {
      throw new Error(`backup integrity check failed: ${row?.integrity_check ?? "no result"}`);
    }
  } finally {
    db.close();
  }
}

/**
 * Copy a checked snapshot onto the target path.
 * Stop the game server first when the target is the live database file.
 */
export function restoreDatabase(backupPath: string, targetPath: string): void {
  const source = resolve(backupPath);
  const target = resolve(targetPath);
  if (source === target) throw new Error("restore target must be a different file from the backup");
  assertBackupIntact(source);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  assertBackupIntact(target);
}

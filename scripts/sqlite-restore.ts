import { resolve } from "node:path";
import { restoreDatabase } from "../server/src/db/backup.ts";

/**
 * Restore a checked snapshot onto a database path.
 * Stop the game server before restoring over its live file.
 * Usage: node --import tsx scripts/sqlite-restore.ts --backup path --target path
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const backup = arg("--backup");
const target = arg("--target");
if (backup === undefined || backup === "" || target === undefined || target === "") {
  console.error("Usage: node --import tsx scripts/sqlite-restore.ts --backup <snapshot> --target <database>");
  process.exit(1);
}

restoreDatabase(resolve(backup), resolve(target));
console.log(`Restored ${resolve(backup)} onto ${resolve(target)}`);

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { backupDatabase } from "../server/src/db/backup.ts";

/**
 * Snapshot the configured SQLite database.
 * Usage: node --import tsx scripts/sqlite-backup.ts [--db path] [--out path]
 */
function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function configuredDatabase(): string {
  const explicit = arg("--db");
  if (explicit !== undefined && explicit !== "") return resolve(explicit);
  const config = JSON.parse(readFileSync(resolve("server_config.json"), "utf8")) as { db?: { file?: string } };
  const file = config.db?.file;
  if (file === undefined || file === "") throw new Error("server_config.json has no db.file; pass --db");
  return resolve(file);
}

const source = configuredDatabase();
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const destination = arg("--out") ?? resolve("persist", "backups", `paws-${stamp}.sqlite`);

await backupDatabase(source, destination);
console.log(`Backup written: ${destination}`);

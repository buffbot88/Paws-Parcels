import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { backupDatabase, restoreDatabase } from "../../server/src/db/backup.ts";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("sqlite backup and restore", () => {
  it("restores a row that was changed after the snapshot", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paws-backup-"));
    directories.push(directory);
    const source = join(directory, "live.sqlite");
    const snapshot = join(directory, "snapshot.sqlite");
    const restored = join(directory, "restored.sqlite");

    const db = new DatabaseSync(source);
    db.exec("CREATE TABLE parcels (id INTEGER PRIMARY KEY, label TEXT)");
    db.prepare("INSERT INTO parcels (label) VALUES (?)").run("fragile letter");
    db.close();

    await backupDatabase(source, snapshot);

    const mutated = new DatabaseSync(source);
    mutated.prepare("UPDATE parcels SET label = ?").run("tampered");
    mutated.close();

    restoreDatabase(snapshot, restored);
    const check = new DatabaseSync(restored, { readOnly: true });
    const row = check.prepare("SELECT label FROM parcels").get() as { label: string };
    check.close();
    expect(row.label).toBe("fragile letter");

    const stillLive = new DatabaseSync(source, { readOnly: true });
    const live = stillLive.prepare("SELECT label FROM parcels").get() as { label: string };
    stillLive.close();
    expect(live.label).toBe("tampered");
  });

  it("refuses a snapshot that is not a database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "paws-backup-bad-"));
    directories.push(directory);
    const junk = join(directory, "not-a-database");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(junk, "this is not sqlite");
    expect(() => restoreDatabase(junk, join(directory, "out.sqlite"))).toThrow();
  });
});

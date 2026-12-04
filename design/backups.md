# SQLite backup and restore

The game keeps one SQLite file, configured as `db.file` in `server_config.json`. The running server is the only writer. These commands use the `node:sqlite` backup API, which copies a consistent snapshot while that writer is running. Git is not a backup of this file.

## Backup

From the repository root, with the server either running or stopped:

```bash
npm run db:backup
```

That reads `db.file` from `server_config.json` and writes `persist/backups/paws-<timestamp>.sqlite`. The script refuses to finish if `PRAGMA integrity_check` on the snapshot is not `ok`.

To choose paths explicitly:

```bash
npm run db:backup -- --db persist/paws-and-parcels.sqlite --out persist/backups/manual.sqlite
```

Take a snapshot before a deploy and before any migration. Copy the snapshot off the machine. A backup that only sits next to the live file is lost with the disk.

## Restore

Stop the game server first. Restoring onto the file the server has open will not replace the database the process is using.

```bash
npm run db:restore -- --backup persist/backups/manual.sqlite --target persist/paws-and-parcels.sqlite
```

The script checks the snapshot, copies it onto the target, and checks the target. Then start the server. On startup the server fails dungeon runs that were `created` or `active`, because those fights lived in process memory and cannot be resumed. Village progress, inventory, stamps, and sessions in the snapshot come back as they were.

Confirm the restore before serving players: start the server, request `GET /api/health`, and sign in with an account that exists in that snapshot.

## What this does not cover

The script does not schedule itself. A cron job or systemd timer on the host must run `npm run db:backup` and move the file off-box. This repository does not install that timer, and nothing here has been pointed at the production database.

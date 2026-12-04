# Backup and restore

* **What is backed up:** a `pg_dump -Fc` of the database streamed through AES-256-GCM (`db.dump.enc`), a copy of the
  encrypted document store (files are already encrypted at rest), and `manifest.json` (table row counts, applied migrations,
  audit-chain head and verification result, sha256 of every stored file) signed with HMAC (`manifest.hmac`).
* **Keys are never inside a backup.** Back up the key directory (`AETHERION_KEY_DIR`) separately and offline; without it a
  backup cannot be decrypted.
* **Schedule:** `BACKUP_INTERVAL_HOURS` (0 = off), `BACKUP_RETENTION` (newest N kept; deletion only inside `BACKUP_DIR`),
  `BACKUP_VERIFY=true` restores every scheduled backup into a scratch database and checks it.
* **Verify:** `npm run backup:verify -- <dir>` or *Sentinel → Verify restore*: decrypts, restores into `aetherion_verify_*`,
  compares row counts, migrations, audit chain against the source and stored-file hashes, then drops the scratch database.
* **Recover:** `npm run restore -- <dir> <new_database_name>` restores into a **new** database and a new storage directory;
  it refuses the live database. Point `DATABASE_*_URL` and `STORAGE_DIR` at the restored copies and restart.
* **Access:** only the platform owner (`backup.manage`, platform scope). Tested in `tests/backup.test.ts` (tampered manifest,
  corrupted dump, unreadable dump, no keys in backup, refusal to overwrite) and in the browser E2E journey.

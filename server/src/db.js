import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Append only: each entry runs once, tracked by PRAGMA user_version.
const MIGRATIONS = [
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE videos (
     video_id TEXT PRIMARY KEY,
     title TEXT NOT NULL DEFAULT '',
     channel TEXT NOT NULL DEFAULT '',
     duration REAL NOT NULL DEFAULT 0,
     thumbnail_url TEXT,
     playlist_index INTEGER NOT NULL DEFAULT 0,
     status TEXT NOT NULL DEFAULT 'queued',
     progress REAL NOT NULL DEFAULT 0,
     speed REAL,
     eta REAL,
     error TEXT,
     attempts INTEGER NOT NULL DEFAULT 0,
     retry_at INTEGER NOT NULL DEFAULT 0,
     size INTEGER,
     height INTEGER,
     sprite TEXT,
     position REAL NOT NULL DEFAULT 0,
     watched INTEGER NOT NULL DEFAULT 0,
     watched_at INTEGER,
     youtube_position REAL,
     youtube_synced_at INTEGER,
     youtube_error TEXT,
     missing_count INTEGER NOT NULL DEFAULT 0,
     added_at INTEGER NOT NULL
   );`,
  `ALTER TABLE videos ADD COLUMN media TEXT;
   ALTER TABLE videos ADD COLUMN preview_error TEXT;
   ALTER TABLE videos ADD COLUMN info TEXT;
   ALTER TABLE videos ADD COLUMN info_at INTEGER;
   ALTER TABLE videos ADD COLUMN segments TEXT;
   ALTER TABLE videos ADD COLUMN segments_at INTEGER;`,
  // Videos missing from the playlist are hidden, and their files kept, until missing_since is old enough.
  `ALTER TABLE videos ADD COLUMN missing_since INTEGER;`,
  // Measured loudness (JSON, see loudness.js), used to normalise playback volume.
  `ALTER TABLE videos ADD COLUMN loudness TEXT;`,
];

export function openDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'pielliptical.db'));
  db.exec('PRAGMA journal_mode = WAL');
  let version = db.prepare('PRAGMA user_version').get().user_version;
  for (; version < MIGRATIONS.length; version++) {
    db.exec(`BEGIN; ${MIGRATIONS[version]} PRAGMA user_version = ${version + 1}; COMMIT;`);
  }

  return {
    raw: db,
    close: () => db.close(),
    getSetting(key, fallback = null) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : fallback;
    },
    setSetting(key, value) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, JSON.stringify(value));
    },
    /** Videos in the playlist. */
    all: () => db.prepare('SELECT * FROM videos WHERE missing_since IS NULL ORDER BY playlist_index, added_at').all(),
    /** Including those hidden while waiting out the retention period. */
    every: () => db.prepare('SELECT * FROM videos ORDER BY playlist_index, added_at').all(),
    get: (id) => db.prepare('SELECT * FROM videos WHERE video_id = ?').get(id),
    insert(v) {
      db.prepare(`INSERT OR IGNORE INTO videos (video_id, title, channel, duration, thumbnail_url, playlist_index, status, added_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(v.videoId, v.title ?? '', v.channel ?? '', v.duration ?? 0, v.thumbnail ?? null, v.index ?? 0,
          v.unavailable ? 'unavailable' : 'queued', Date.now());
    },
    update(id, fields) {
      const keys = Object.keys(fields); // keys always come from our own code
      if (!keys.length) return;
      db.prepare(`UPDATE videos SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE video_id = ?`)
        .run(...keys.map((k) => fields[k]), id);
    },
    remove: (id) => db.prepare('DELETE FROM videos WHERE video_id = ?').run(id),
  };
}

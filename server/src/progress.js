// Server-wide watch position, mirrored to the YouTube account.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cookiePath, hasCookies } from './cookies.js';

const exec = promisify(execFile);
export const PUSH_EVERY_MS = 5 * 60_000;
export const SILENCE_MS = 45_000; // a playing client reports every 10 s

export function ytdlpPusher(config) {
  const script = new URL('../scripts/push_progress.py', import.meta.url).pathname;
  return async (videoId, position) => {
    if (!hasCookies(config)) throw new Error('Connect YouTube watch history in Settings to sync watch progress.');
    try {
      await exec(config.python, [script, videoId, String(position), cookiePath(config)], { timeout: 90_000 });
    } catch (e) {
      throw new Error(String(e.stderr || e.message).trim().split('\n').at(-1));
    }
  };
}

/** Prefers the TV sign-in; falls back to uploaded cookies if that is not connected. */
export function chooseBackend({ tvauth, cookiePush, db }) {
  return async (videoId, position) => {
    if (tvauth.connected()) return tvauth.push(videoId, position, db.get(videoId)?.duration ?? 0);
    return cookiePush(videoId, position);
  };
}

export const TV_PUSH_EVERY_MS = 4 * 60_000; // every fourth minute while playing, as the TV app does

/** `every` is a function so the interval can follow which backend is in use. */
export function createProgress({ db, push, now = Date.now, every = () => PUSH_EVERY_MS }) {
  const sessions = new Map(); // videoId -> { lastSeen, lastPush, playing }
  const queued = new Map(); // videoId -> latest position to push
  let draining = null;

  // Pushes are serialised and coalesced: only the newest position per video is sent.
  function enqueue(videoId, position) {
    queued.set(videoId, position);
    draining ??= (async () => {
      // Yield first: otherwise a pass that skips everything finishes before `draining` is
      // assigned, and the queue stays stuck on that finished promise until a restart.
      await null;
      while (queued.size) {
        const [id, pos] = queued.entries().next().value;
        queued.delete(id);
        const row = db.get(id);
        if (!row || (row.youtube_position !== null && Math.abs(row.youtube_position - pos) < 2)) continue;
        try {
          await push(id, Math.max(Math.floor(pos), 3)); // never report less than 3 s, as the TV app does
          console.log(`watch history: ${id} at ${Math.floor(pos)}s sent`);
          db.update(id, { youtube_position: pos, youtube_synced_at: now(), youtube_error: null });
        } catch (e) {
          console.warn(`watch history: ${id} at ${Math.floor(pos)}s failed: ${e.message}`);
          db.update(id, { youtube_error: e.message.slice(0, 300) });
        }
      }
      draining = null;
    })();
  }

  return {
    idle: () => draining ?? Promise.resolve(),

    report(videoId, { position, state }) {
      const row = db.get(videoId);
      if (!row) return null;
      const duration = row.duration || Infinity;
      const pos = Math.max(0, Math.min(Number(position) || 0, duration));
      const finished = Number.isFinite(duration) && pos >= Math.max(duration - 15, duration * 0.95);
      // Finished videos restart from the beginning here; YouTube is told the real position.
      db.update(videoId, { position: finished ? 0 : pos, watched: finished || row.watched ? 1 : 0, watched_at: now() });

      const known = sessions.get(videoId);
      const session = known ?? { lastPush: now() };
      session.lastSeen = now();
      session.position = pos;
      session.playing = state === 'playing';
      sessions.set(videoId, session);

      // The first report of a session goes out at once, so YouTube sees playback begin.
      if (!known || !session.playing || now() - session.lastPush >= every()) {
        session.lastPush = now();
        enqueue(videoId, pos);
      }
      return db.get(videoId);
    },

    /** Catches clients that vanished without saying goodbye (crash, power off, network loss). */
    sweep() {
      for (const [id, s] of sessions) {
        if (now() - s.lastSeen < SILENCE_MS) continue;
        if (s.playing) enqueue(id, s.position);
        sessions.delete(id);
      }
    },

    async flush() {
      for (const [id, s] of sessions) if (s.playing) enqueue(id, s.position);
      await this.idle();
    },
  };
}

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Milliseconds until the next local 02:00 (container TZ). */
export function msUntil(hour, from = new Date()) {
  const next = new Date(from);
  next.setHours(hour, 0, 0, 0);
  if (next <= from) next.setDate(next.getDate() + 1);
  return next - from;
}

export function createUpdater({ config, db, downloader }) {
  const version = async () => (await exec(config.ytdlp, ['--version'])).stdout.trim();
  return {
    version: () => version().catch(() => null),
    update: () => downloader.whilePaused(async () => {
      const result = { at: Date.now(), error: null };
      try {
        await exec(config.python, ['-m', 'pip', 'install', '--upgrade', '--disable-pip-version-check', 'yt-dlp[default]'],
          { timeout: 10 * 60_000 });
        result.version = await version();
      } catch (e) {
        result.error = String(e.stderr || e.message).trim().split('\n').at(-1);
      }
      db.setSetting('lastUpdate', result);
      return result;
    }),
  };
}

export function daily(hour, task) {
  let timer;
  const schedule = () => {
    timer = setTimeout(async () => {
      await task().catch((e) => console.error(e));
      schedule();
    }, msUntil(hour));
  };
  schedule();
  return () => clearTimeout(timer);
}

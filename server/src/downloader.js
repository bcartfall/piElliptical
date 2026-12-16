// One-at-a-time yt-dlp queue, followed by thumbnail and seek-preview generation.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { cookieArgs } from './cookies.js';

export const QUALITIES = { '1080p': 1080, '4k': 2160 };
const MAX_ATTEMPTS = 5;
const PREFIX = 'PIE|';

export function ytdlpArgs(config, videoId, quality, outDir) {
  return [
    '--no-playlist', '--newline', '--no-mtime', '--js-runtimes', 'node',
    // Best quality up to the cap. VP9 ahead of AV1: more TV boxes decode it in hardware.
    '-f', 'bv*+ba/b',
    '-S', `res:${QUALITIES[quality] ?? 1080},fps,vcodec:vp9,acodec:aac`,
    '--merge-output-format', 'mp4', '--remux-video', 'mp4',
    // Index at the front of the file so seeking works immediately.
    '--postprocessor-args', 'Merger+ffmpeg_o:-movflags +faststart',
    '--progress', '--progress-template',
    `download:${PREFIX}%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.format_id)s`,
    ...cookieArgs(config),
    '-o', path.join(outDir, 'video.%(ext)s'),
    '--', `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

export function parseProgress(line) {
  if (!line.startsWith(PREFIX)) return null;
  const [done, total, estimate, speed, eta, format] = line.slice(PREFIX.length).split('|');
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
  const size = num(total) || num(estimate);
  return { fraction: size ? Math.min(1, num(done) / size) : 0, speed: num(speed), eta: num(eta), format };
}

function run(command, args, { onLine, onChild } = {}) {
  return new Promise((resolve, reject) => {
    // detached: own process group, so cancelling also stops yt-dlp's ffmpeg children.
    const child = spawn(command, args, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    onChild?.(child);
    let out = '';
    let err = '';
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      if (onLine) onLine(line);
      else out += `${line}\n`;
    });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) return resolve(out);
      const errors = err.split('\n').filter((l) => l.startsWith('ERROR'));
      reject(new Error(errors.at(-1) || err.trim().split('\n').at(-1) || `${command} exited with ${code}`));
    });
  });
}

export async function makePreviews(config, file, dir, duration) {
  const interval = Math.max(5, Math.ceil(duration / 200));
  const [cols, rows, width, height] = [5, 5, 160, 90];
  for (const name of await fs.readdir(dir)) {
    if (name.startsWith('sheet_')) await fs.rm(path.join(dir, name));
  }
  await run(config.ffmpeg, [
    '-v', 'error', '-y',
    '-skip_frame', 'nokey', // decode keyframes only: far cheaper for 4K on a NAS
    '-i', file, '-an',
    '-vf', `fps=1/${interval},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,tile=${cols}x${rows}`,
    '-q:v', '5', path.join(dir, 'sheet_%03d.jpg'),
  ]);
  const sheets = (await fs.readdir(dir)).filter((n) => n.startsWith('sheet_')).length;
  return { interval, cols, rows, width, height, sheets };
}

async function saveThumbnail(config, url, file, target, duration) {
  if (url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res?.ok) return fs.writeFile(target, Buffer.from(await res.arrayBuffer()));
  }
  await run(config.ffmpeg, ['-v', 'error', '-y', '-ss', String(duration / 10), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', target]);
}

export async function probe(config, file) {
  const json = JSON.parse(await run(config.ffprobe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration,size', '-of', 'json', file,
  ]));
  const s = json.streams?.[0] ?? {};
  return {
    height: Math.min(s.width || 0, s.height || 0) || null, // "1080p" means the short side
    duration: Number(json.format?.duration) || 0,
    size: Number(json.format?.size) || null,
  };
}

export function createDownloader({ config, db }) {
  let current = null; // { videoId, child, cancelled, done }
  let paused = false;
  let stopped = false;

  function next() {
    return db.raw.prepare(
      `SELECT * FROM videos WHERE status = 'queued' OR (status = 'error' AND attempts < ? AND retry_at <= ?)
       ORDER BY status = 'error', playlist_index LIMIT 1`,
    ).get(MAX_ATTEMPTS, Date.now());
  }

  async function download(row, job) {
    const id = row.video_id;
    const dir = path.join(config.videosDir, id);
    const file = path.join(dir, 'video.mp4');
    db.update(id, { status: 'downloading', progress: 0, error: null });
    await fs.mkdir(dir, { recursive: true });

    const formats = [];
    await run(config.ytdlp, ytdlpArgs(config, id, db.getSetting('maxQuality', '1080p'), dir), {
      onChild: (child) => {
        job.child = child;
        if (job.cancelled) kill(child);
      },
      onLine: (line) => {
        const p = parseProgress(line);
        if (!p || job.cancelled) return;
        if (!formats.includes(p.format)) formats.push(p.format);
        // Video stream first (90%), then audio (10%).
        const overall = formats.length === 1 ? p.fraction * 0.9 : 0.9 + p.fraction * 0.1;
        db.update(id, { progress: overall * 0.99, speed: p.speed, eta: p.eta });
      },
    });
    if (job.cancelled) return;
    if (!fsSync.existsSync(file)) throw new Error('yt-dlp finished but produced no video.mp4');

    db.update(id, { status: 'processing', progress: 0.99, speed: null, eta: null });
    const info = await probe(config, file);
    // A missing preview or thumbnail should not make the video unplayable.
    const sprite = await makePreviews(config, file, dir, info.duration).catch((e) => {
      console.warn(`previews failed for ${id}: ${e.message}`);
      return null;
    });
    await saveThumbnail(config, row.thumbnail_url, file, path.join(dir, 'thumb.jpg'), info.duration)
      .catch((e) => console.warn(`thumbnail failed for ${id}: ${e.message}`));
    if (job.cancelled) return;
    db.update(id, {
      status: 'ready', progress: 1, attempts: 0, error: null,
      height: info.height, size: info.size, duration: info.duration || row.duration,
      sprite: sprite && JSON.stringify(sprite),
    });
  }

  function kill(child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  }

  function kick() {
    if (current || paused || stopped) return;
    const row = next();
    if (!row) return;
    const job = { videoId: row.video_id, child: null, cancelled: false };
    current = job;
    job.done = download(row, job)
      .catch((e) => {
        if (job.cancelled) return;
        const attempts = row.attempts + 1;
        db.update(row.video_id, {
          status: 'error', error: e.message.slice(0, 500), attempts, speed: null, eta: null,
          retry_at: Date.now() + attempts * attempts * 60_000,
        });
      })
      .finally(() => {
        current = null;
        setImmediate(kick);
      });
  }

  return {
    kick,
    /** Call once at start-up: anything mid-download when we stopped goes back in the queue. */
    recover() {
      db.raw.prepare(`UPDATE videos SET status = 'queued', progress = 0 WHERE status IN ('downloading', 'processing')`).run();
    },
    async cancel(videoId) {
      const job = current;
      if (job?.videoId !== videoId) return;
      job.cancelled = true;
      if (job.child) kill(job.child);
      await job.done;
    },
    /** Run fn while no download is active (used for updating yt-dlp). */
    async whilePaused(fn) {
      paused = true;
      try {
        await current?.done;
        return await fn();
      } finally {
        paused = false;
        kick();
      }
    },
    async stop() {
      stopped = true;
      if (current) await this.cancel(current.videoId);
    },
  };
}

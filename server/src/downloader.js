// One-at-a-time yt-dlp queue. Videos are playable as soon as they are downloaded; a second
// worker makes the seek previews afterwards.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { cookieArgs } from './cookies.js';
import { LOUDNESS_VERSION, measureLoudness } from './loudness.js';

export const QUALITIES = { '1080p': 1080, '4k': 2160 };
const MAX_ATTEMPTS = 5;
const PREFIX = 'PIE|';

// Seek preview layout. Bump `version` to have every video's previews rebuilt (e.g. new JPEG settings).
export const PREVIEW = { version: 2, width: 320, height: 180, cols: 5, rows: 5 };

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
    // yt-dlp's codec string (e.g. av01.0.09M.08), shown in the players.
    '--no-simulate', '--print-to-file', 'after_move:%(.{vcodec})j', path.join(outDir, 'info.json'),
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

export async function makePreviews(config, file, dir, duration, onChild) {
  const { version, width, height, cols, rows } = PREVIEW;
  const interval = Math.max(5, Math.ceil(duration / 200));
  // A new prefix each time: players and caches keep the old sheets until the new set is complete.
  const prefix = `p${version}_${Date.now().toString(36)}_`;
  await run(config.ffmpeg, [
    '-v', 'error', '-y',
    '-skip_frame', 'nokey', // decode keyframes only: far cheaper for 4K on a NAS
    '-i', file, '-an',
    '-vf', `fps=1/${interval},scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,tile=${cols}x${rows}`,
    '-q:v', '2', '-qmin', '1', path.join(dir, `${prefix}%03d.jpg`),
  ], { onChild });
  const sheets = (await fs.readdir(dir)).filter((n) => n.startsWith(prefix)).length;
  if (!sheets) throw new Error('ffmpeg produced no preview sheets');
  const count = Math.min(Math.ceil(duration / interval), sheets * cols * rows);
  return { version, interval, cols, rows, width, height, sheets, count, prefix };
}

export const previewIsCurrent = (sprite) =>
  Boolean(sprite) && ['version', 'width', 'height', 'cols', 'rows'].every((k) => sprite[k] === PREVIEW[k]);

async function saveThumbnail(config, url, file, target, duration) {
  if (url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res?.ok) return fs.writeFile(target, Buffer.from(await res.arrayBuffer()));
  }
  await run(config.ffmpeg, ['-v', 'error', '-y', '-ss', String(duration / 10), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', target]);
}

/** RFC 6381 style codec string from ffprobe, for files where yt-dlp's was not recorded. */
export function codecString(s) {
  const depth = /12/.test(s.pix_fmt) ? '12' : /10/.test(s.pix_fmt) ? '10' : '08';
  const two = (n) => String(n).padStart(2, '0');
  if (s.codec_name === 'av1' && s.level >= 0) return `av01.0.${two(s.level)}M.${depth}`;
  if (s.codec_name === 'vp9') return s.level > 0 ? `vp09.0${depth === '08' ? 0 : 2}.${two(s.level)}.${depth}` : 'vp9';
  if (s.codec_name === 'h264' && s.level > 0) {
    const profile = { Baseline: '4200', 'Constrained Baseline': '42E0', Main: '4D40', High: '6400' }[s.profile] ?? '6400';
    return `avc1.${profile}${s.level.toString(16).padStart(2, '0').toUpperCase()}`;
  }
  return s.codec_name ?? '';
}

export async function probe(config, file) {
  const json = JSON.parse(await run(config.ffprobe, [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries',
    'stream=width,height,codec_name,profile,level,pix_fmt,avg_frame_rate,bit_rate:format=duration,size', '-of', 'json', file,
  ]));
  const s = json.streams?.[0] ?? {};
  const duration = Number(json.format?.duration) || 0;
  const size = Number(json.format?.size) || null;
  const [num, den] = String(s.avg_frame_rate ?? '').split('/').map(Number);
  const height = Math.min(s.width || 0, s.height || 0) || null; // "1080p" means the short side
  return {
    height, duration, size,
    media: {
      height,
      fps: den ? Math.round(num / den) : null,
      codec: codecString(s),
      bitrate: Number(s.bit_rate) || (size && duration ? Math.round((size * 8) / duration) : null),
    },
  };
}

async function probeWithCodec(config, file, dir) {
  const info = await probe(config, file);
  const printed = await fs.readFile(path.join(dir, 'info.json'), 'utf8').catch(() => '');
  try {
    const { vcodec } = JSON.parse(printed.trim().split('\n').at(-1));
    if (vcodec && vcodec !== 'none') info.media.codec = vcodec;
  } catch { /* no record; keep the ffprobe guess */ }
  return info;
}

// Videos downloaded before loudness was measured, or measured by an older method.
function loudnessStale(row) {
  try { return !row.loudness || JSON.parse(row.loudness).v !== LOUDNESS_VERSION; } catch { return true; }
}

export function createDownloader({ config, db }) {
  let current = null; // { videoId, child, cancelled, done }
  let previewing = null; // same shape, for the preview worker
  let paused = false;
  let stopped = false;

  function next() {
    return db.raw.prepare(
      `SELECT * FROM videos WHERE missing_since IS NULL AND (status = 'queued' OR (status = 'error' AND attempts < ? AND retry_at <= ?))
       ORDER BY status = 'error', playlist_index LIMIT 1`,
    ).get(MAX_ATTEMPTS, Date.now());
  }

  async function download(row, job) {
    const id = row.video_id;
    const dir = path.join(config.videosDir, id);
    const file = path.join(dir, 'video.mp4');
    db.update(id, { status: 'downloading', progress: 0, error: null });
    await fs.mkdir(dir, { recursive: true });
    await fs.rm(path.join(dir, 'info.json'), { force: true }); // yt-dlp appends to it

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
    const info = await probeWithCodec(config, file, dir);
    await saveThumbnail(config, row.thumbnail_url, file, path.join(dir, 'thumb.jpg'), info.duration)
      .catch((e) => console.warn(`thumbnail failed for ${id}: ${e.message}`));
    if (job.cancelled) return;
    // Audio only, so quick. Done before "ready" so the first playback is already at the right level.
    const loudness = await measureLoudness(config, file, { onChild: (child) => { job.child = child; } });
    if (job.cancelled) return;
    db.update(id, {
      status: 'ready', loudness: JSON.stringify(loudness), progress: 1, attempts: 0, error: null,
      height: info.height, size: info.size, duration: info.duration || row.duration,
      media: JSON.stringify(info.media), sprite: null, preview_error: null, segments: null,
    });
    kickPreviews();
  }

  // Ready videos whose previews are missing or from older settings, in playlist order.
  function nextPreview() {
    return db.all().find((v) => v.status === 'ready'
      && (loudnessStale(v)
        || (v.preview_error !== `v${PREVIEW.version}`
          && (!v.media || !previewIsCurrent(v.sprite && JSON.parse(v.sprite))))));
  }

  async function preview(row, job) {
    const id = row.video_id;
    const dir = path.join(config.videosDir, id);
    const file = path.join(dir, 'video.mp4');
    // Videos downloaded by an older version have no media details yet.
    if (!row.media) db.update(id, { media: JSON.stringify((await probeWithCodec(config, file, dir)).media) });
    if (loudnessStale(row)) {
      const loudness = await measureLoudness(config, file, { onChild: (child) => { job.child = child; } });
      if (job.cancelled) return;
      db.update(id, { loudness: JSON.stringify(loudness) });
    }
    if (previewIsCurrent(row.sprite && JSON.parse(row.sprite))) return;
    const sprite = await makePreviews(config, file, dir, row.duration, (child) => {
      job.child = child;
      try { os.setPriority(child.pid, 10); } catch { /* playback priority is a nicety */ }
      if (job.cancelled) kill(child);
    });
    if (job.cancelled) return;
    db.update(id, { sprite: JSON.stringify(sprite), preview_error: null });
    for (const name of await fs.readdir(dir)) {
      if (/^(sheet_|p\d+_)/.test(name) && !name.startsWith(sprite.prefix)) await fs.rm(path.join(dir, name), { force: true });
    }
  }

  function kickPreviews() {
    if (previewing || stopped) return;
    const row = nextPreview();
    if (!row) return;
    const job = { videoId: row.video_id, child: null, cancelled: false };
    previewing = job;
    job.done = preview(row, job)
      .catch((e) => {
        if (job.cancelled) return;
        console.warn(`previews failed for ${row.video_id}: ${e.message}`);
        db.update(row.video_id, { preview_error: `v${PREVIEW.version}` });
      })
      .finally(() => {
        previewing = null;
        setImmediate(kickPreviews);
      });
  }

  function kill(child) {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
  }

  function kick() {
    kickPreviews();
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
      for (const job of [current, previewing]) {
        if (job?.videoId !== videoId) continue;
        job.cancelled = true;
        if (job.child) kill(job.child);
        await job.done;
      }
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
      for (const job of [current, previewing]) if (job) await this.cancel(job.videoId);
    },
  };
}

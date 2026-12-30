import http from 'node:http';
import { readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { authorised, readJson, sameOrigin, sendFile, sendJson } from './http.js';
import { PREVIEW, QUALITIES, previewIsCurrent } from './downloader.js';
import { CATEGORIES, DEFAULT_CATEGORIES } from './extras.js';
import { parsePlaylistId } from './youtube.js';
import { hasCookies, saveCookies } from './cookies.js';
import { audioGain, measuredLoudness } from './loudness.js';

const VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version; } catch { return null; }
})();

// `audio`: { enabled, target } - the volume normalisation setting.
export function publicVideo(row, audio = { enabled: false }) {
  const media = `/media/${row.video_id}`;
  const sprite = row.sprite ? JSON.parse(row.sprite) : null;
  return {
    id: row.video_id, title: row.title, channel: row.channel, duration: row.duration,
    status: row.status, progress: row.progress, speed: row.speed, eta: row.eta, error: row.error,
    height: row.height, size: row.size,
    position: row.position, watched: Boolean(row.watched),
    youtubePosition: row.youtube_position, youtubeSyncedAt: row.youtube_synced_at, youtubeError: row.youtube_error,
    thumbnail: row.status === 'ready' ? `${media}/thumb.jpg` : row.thumbnail_url,
    stream: row.status === 'ready' ? `${media}/video.mp4` : null,
    media: row.media ? JSON.parse(row.media) : null,
    // dB for the player to apply so this video plays at the target loudness (0 = leave alone).
    audioGain: audio.enabled ? audioGain(row.loudness, audio.target) : 0,
    // What the gain is based on, so players can say why they do (or do not) adjust the volume.
    audio: { enabled: Boolean(audio.enabled), loudness: measuredLoudness(row.loudness), target: audio.target ?? null },
    previewPending: row.status === 'ready' && !previewIsCurrent(sprite) && row.preview_error !== `v${PREVIEW.version}`,
    // The layout travels with the sheets, so clients work with sets made under older settings.
    preview: sprite && {
      ...sprite,
      urls: Array.from({ length: sprite.sheets },
        (_, i) => `${media}/${sprite.prefix ?? 'sheet_'}${String(i + 1).padStart(3, '0')}.jpg`),
    },
  };
}

export function createApp({ config, db, youtube, library, downloader, progress, updater, extras, tvauth }) {
  const background = (p) => p.catch((e) => console.warn(e.message));
  let ytdlpVersion;
  const normalizeAudio = () => db.getSetting('normalizeAudio', true) !== false;
  // Volume (0..1) the viewer last chose, remembered per channel name.
  const channelVolumes = () => db.getSetting('channelVolumes', {});
  const pub = (row, volumes = channelVolumes()) => ({
    ...publicVideo(row, { enabled: normalizeAudio(), target: config.loudnessTarget }),
    volume: volumes[row.channel] ?? null,
  });

  async function settings() {
    ytdlpVersion ??= await updater.version();
    return {
      version: VERSION,
      maxQuality: db.getSetting('maxQuality', '1080p'),
      normalizeAudio: normalizeAudio(),
      qualities: Object.keys(QUALITIES),
      playlistId: library.playlistId(),
      youtube: { connected: youtube.connected(), pending: youtube.pendingAuth() },
      cookies: hasCookies(config),
      history: { connected: tvauth.connected(), pending: tvauth.pending() },
      sponsorCategories: db.getSetting('sponsorCategories', DEFAULT_CATEGORIES),
      allSponsorCategories: CATEGORIES,
      sync: library.state,
      ytdlp: { version: ytdlpVersion, lastUpdate: db.getSetting('lastUpdate') },
    };
  }

  const routes = [
    ['GET', /^\/api\/videos$/, () => ({
      videos: (() => { const v = channelVolumes(); return db.all().map((row) => pub(row, v)); })(), sync: library.state, lastPlayed: db.getSetting('lastPlayed'),
    })],
    ['POST', /^\/api\/videos$/, async ({ body }) => pub(await library.add(body.url))],
    ['GET', /^\/api\/videos\/([\w-]{11})$/, ({ id }) => {
      const row = db.get(id);
      if (!row) throw Object.assign(new Error('No such video.'), { status: 404 });
      return pub(row);
    }],
    ['DELETE', /^\/api\/videos\/([\w-]{11})$/, async ({ id }) => { await library.remove(id); return { ok: true }; }],
    ['POST', /^\/api\/videos\/([\w-]{11})\/move$/, async ({ id, body }) => {
      if (!Number.isInteger(body.index)) throw Object.assign(new Error('index must be an integer'), { status: 400 });
      await library.move(id, body.index);
      return { ok: true };
    }],
    ['POST', /^\/api\/videos\/([\w-]{11})\/progress$/, ({ id, body }) => {
      const row = progress.report(id, body);
      if (!row) throw Object.assign(new Error('No such video.'), { status: 404 });
      // Only "playing" counts: a late "stopped" from the previous video must not win.
      if (body.state === 'playing') db.setSetting('lastPlayed', id);
      return { position: row.position, watched: Boolean(row.watched) };
    }],
    ['GET', /^\/api\/videos\/([\w-]{11})\/details$/, ({ id }) => extras.details(id)],
    ['GET', /^\/api\/videos\/([\w-]{11})\/segments$/, ({ id }) => extras.segments(id)],
    ['POST', /^\/api\/videos\/([\w-]{11})\/like$/, ({ id, body }) => {
      if (typeof body.liked !== 'boolean') throw Object.assign(new Error('liked must be true or false'), { status: 400 });
      return extras.like(id, body.liked);
    }],
    // Retry a failed download, or fetch again at the current quality setting.
    ['POST', /^\/api\/videos\/([\w-]{11})\/redownload$/, async ({ id }) => {
      await downloader.cancel(id);
      // yt-dlp skips files that already exist, so drop the old one first.
      await fs.rm(path.join(config.videosDir, id, 'video.mp4'), { force: true });
      db.update(id, { status: 'queued', attempts: 0, progress: 0, error: null });
      downloader.kick();
      return { ok: true };
    }],
    ['PUT', /^\/api\/channel-volume$/, ({ body }) => {
      const { channel, volume } = body;
      if (typeof channel !== 'string' || !channel.trim() || channel.length > 200) {
        throw Object.assign(new Error('Expected a channel name.'), { status: 400 });
      }
      if (typeof volume !== 'number' || !(volume >= 0 && volume <= 1)) {
        throw Object.assign(new Error('Volume must be between 0 and 1.'), { status: 400 });
      }
      const all = channelVolumes();
      const value = Math.round(volume * 100) / 100;
      if (value === 1) delete all[channel]; else all[channel] = value;
      db.setSetting('channelVolumes', all);
      return { channel, volume: value };
    }],
    ['POST', /^\/api\/sync$/, async () => { await library.sync(); return { ok: true }; }],
    ['GET', /^\/api\/settings$/, settings],
    ['PUT', /^\/api\/settings$/, async ({ body }) => {
      if (body.maxQuality !== undefined) {
        if (!Object.hasOwn(QUALITIES, body.maxQuality)) throw Object.assign(new Error('Unknown quality'), { status: 400 });
        db.setSetting('maxQuality', body.maxQuality);
      }
      if (body.normalizeAudio !== undefined) {
        if (typeof body.normalizeAudio !== 'boolean') throw Object.assign(new Error('normalizeAudio must be true or false'), { status: 400 });
        db.setSetting('normalizeAudio', body.normalizeAudio);
      }
      if (body.sponsorCategories !== undefined) {
        const list = body.sponsorCategories;
        if (!Array.isArray(list) || !list.every((c) => CATEGORIES.includes(c))) {
          throw Object.assign(new Error('Unknown SponsorBlock category'), { status: 400 });
        }
        db.setSetting('sponsorCategories', list);
      }
      if (body.playlistId !== undefined) {
        const id = parsePlaylistId(body.playlistId);
        if (id === null) throw Object.assign(new Error('That is not a playlist ID or URL.'), { status: 400 });
        // Switching playlists replaces the library, so make the client say so.
        if (id !== library.playlistId() && db.all().length && !body.confirm) {
          throw Object.assign(new Error('Changing playlist removes videos that are not in the new one from the list. Their files are deleted after 14 days.'),
            { status: 409, code: 'confirm' });
        }
        db.setSetting('playlistId', id);
        background(library.sync());
      }
      return settings();
    }],
    ['PUT', /^\/api\/cookies$/, async ({ body }) => {
      if (!saveCookies(config, body.cookies)) {
        throw Object.assign(new Error('Expected a Netscape-format cookies.txt containing youtube.com cookies.'), { status: 400 });
      }
      return settings();
    }],
    ['POST', /^\/api\/history\/connect$/, () => tvauth.start()],
    ['POST', /^\/api\/history\/disconnect$/, () => { tvauth.disconnect(); return { ok: true }; }],
    ['POST', /^\/api\/youtube\/connect$/, () => youtube.startAuth()],
    ['POST', /^\/api\/youtube\/disconnect$/, () => { youtube.disconnect(); return { ok: true }; }],
    ['POST', /^\/api\/ytdlp\/update$/, async () => {
      const result = await updater.update();
      ytdlpVersion = undefined;
      return result;
    }],
  ];

  return http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://local');
      if (pathname === '/healthz') return sendJson(res, 200, { ok: true });
      if (!authorised(req, config.password)) {
        res.writeHead(401, { 'www-authenticate': 'Basic realm="piElliptical"' });
        return res.end();
      }
      if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin request blocked' });

      for (const [method, pattern, handler] of routes) {
        const match = req.method === method && pattern.exec(pathname);
        if (!match) continue;
        const body = ['POST', 'PUT'].includes(method) ? await readJson(req) : {};
        return sendJson(res, 200, await handler({ id: match[1], body }));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 404, { error: 'Not found' });

      const media = /^\/media\/([\w-]{11})\/(video\.mp4|thumb\.jpg|(?:sheet_|p\d+_[a-z0-9]+_)\d{3}\.jpg)$/.exec(pathname);
      if (media) return await sendFile(req, res, path.join(config.videosDir, media[1], media[2]));
      if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) return sendJson(res, 404, { error: 'Not found' });

      const file = path.join(config.webDir, pathname === '/' ? 'index.html' : path.normalize(pathname));
      if (!file.startsWith(config.webDir + path.sep)) return sendJson(res, 404, { error: 'Not found' });
      return await sendFile(req, res, file, pathname.startsWith('/assets/') ? 'max-age=31536000, immutable' : 'no-cache');
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: e.message, code: e.code });
      else res.destroy();
    }
  });
}

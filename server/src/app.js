import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { authorised, readJson, sameOrigin, sendFile, sendJson } from './http.js';
import { QUALITIES } from './downloader.js';
import { parsePlaylistId } from './youtube.js';
import { hasCookies, saveCookies } from './cookies.js';

export function publicVideo(row) {
  const media = `/media/${row.video_id}`;
  const sprite = row.sprite ? JSON.parse(row.sprite) : null;
  return {
    id: row.video_id, title: row.title, channel: row.channel, duration: row.duration,
    status: row.status, progress: row.progress, speed: row.speed, eta: row.eta, error: row.error,
    height: row.height, size: row.size,
    position: row.position, watched: Boolean(row.watched),
    youtubeSyncedAt: row.youtube_synced_at, youtubeError: row.youtube_error,
    thumbnail: row.status === 'ready' ? `${media}/thumb.jpg` : row.thumbnail_url,
    stream: row.status === 'ready' ? `${media}/video.mp4` : null,
    preview: sprite && {
      ...sprite,
      urls: Array.from({ length: sprite.sheets }, (_, i) => `${media}/sheet_${String(i + 1).padStart(3, '0')}.jpg`),
    },
  };
}

export function createApp({ config, db, youtube, library, downloader, progress, updater }) {
  const background = (p) => p.catch((e) => console.warn(e.message));
  let ytdlpVersion;

  async function settings() {
    ytdlpVersion ??= await updater.version();
    return {
      maxQuality: db.getSetting('maxQuality', '1080p'),
      qualities: Object.keys(QUALITIES),
      playlistId: library.playlistId(),
      youtube: { connected: youtube.connected(), pending: youtube.pendingAuth() },
      cookies: hasCookies(config),
      sync: library.state,
      ytdlp: { version: ytdlpVersion, lastUpdate: db.getSetting('lastUpdate') },
    };
  }

  const routes = [
    ['GET', /^\/api\/videos$/, () => ({ videos: db.all().map(publicVideo), sync: library.state })],
    ['POST', /^\/api\/videos$/, async ({ body }) => publicVideo(await library.add(body.url))],
    ['GET', /^\/api\/videos\/([\w-]{11})$/, ({ id }) => {
      const row = db.get(id);
      if (!row) throw Object.assign(new Error('No such video.'), { status: 404 });
      return publicVideo(row);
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
      return { position: row.position, watched: Boolean(row.watched) };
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
    ['POST', /^\/api\/sync$/, async () => { await library.sync(); return { ok: true }; }],
    ['GET', /^\/api\/settings$/, settings],
    ['PUT', /^\/api\/settings$/, async ({ body }) => {
      if (body.maxQuality !== undefined) {
        if (!Object.hasOwn(QUALITIES, body.maxQuality)) throw Object.assign(new Error('Unknown quality'), { status: 400 });
        db.setSetting('maxQuality', body.maxQuality);
      }
      if (body.playlistId !== undefined) {
        const id = parsePlaylistId(body.playlistId);
        if (id === null) throw Object.assign(new Error('That is not a playlist ID or URL.'), { status: 400 });
        // Switching playlists replaces the library, so make the client say so.
        if (id !== library.playlistId() && db.all().length && !body.confirm) {
          throw Object.assign(new Error('Changing playlist deletes downloaded videos that are not in the new one.'),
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

      const media = /^\/media\/([\w-]{11})\/(video\.mp4|thumb\.jpg|sheet_\d{3}\.jpg)$/.exec(pathname);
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

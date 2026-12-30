// A fake YouTube (Data API + OAuth) and fake yt-dlp so tests need no network.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { createYouTube } from '../src/youtube.js';
import { createDownloader } from '../src/downloader.js';
import { createLibrary } from '../src/library.js';
import { chooseBackend, createProgress } from '../src/progress.js';
import { createApp } from '../src/app.js';
import { createExtras } from '../src/extras.js';
import { createTvAuth } from '../src/tvauth.js';

export function fakeYouTube(ids) {
  const state = { ids: [...ids], fail: false, rating: 'none', sponsorQueries: [], tv: [] };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    let raw = '';
    for await (const c of req) raw += c;
    const reply = (body, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(body === null ? '' : JSON.stringify(body));
    };
    const item = (id, position) => ({
      id: `item-${id}`,
      snippet: { title: `Video ${id[0]}`, videoOwnerChannelTitle: 'Channel', position, resourceId: { videoId: id }, thumbnails: {} },
    });
    if (url.pathname.startsWith('/api/skipSegments/')) {
      state.sponsorQueries.push(url.pathname);
      const seg = (start, end, category) => ({ segment: [start, end], category, actionType: 'skip' });
      return reply([{ videoID: 'aaaaaaaaaaa', segments: [seg(20, 30, 'sponsor'), seg(2, 4, 'intro')] }]);
    }
    if (url.pathname === '/channels') {
      return reply({ items: [{ snippet: { thumbnails: { default: { url: 'https://example/icon.jpg' } } } }] });
    }
    if (url.pathname === '/videos/getRating') return reply({ items: [{ rating: state.rating }] });
    if (url.pathname === '/videos/rate') {
      state.rating = url.searchParams.get('rating');
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === '/videos' && url.searchParams.get('part').includes('statistics')) {
      return reply({ items: [{ snippet: { channelId: 'c', channelTitle: 'Channel', description: 'About it' }, statistics: { viewCount: '1234', likeCount: '10' } }] });
    }
    // --- YouTube TV: page, script, device sign-in, player, tracking
    if (url.pathname === '/tv') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<script id="base-js" src="/s/base.js"></script>{"visitorData":"VISITOR1"}'); }
    if (url.pathname === '/s/base.js') { res.writeHead(200); return res.end('x={clientId:"123-abc.apps.googleusercontent.com",\nsecret:"SECRET1"};'); }
    if (url.pathname === '/o/oauth2/device/code') {
      state.tv.push(['device', JSON.parse(raw)]);
      return reply({ device_code: 'dc', user_code: 'ABC-DEF', verification_url: 'https://www.youtube.com/activate', expires_in: 600, interval: 0 });
    }
    if (url.pathname === '/o/oauth2/token') {
      const b = JSON.parse(raw);
      state.tv.push(['token', b]);
      if (b.grant_type === 'refresh_token') return reply(b.refresh_token === 'tv-refresh' ? { access_token: 'tv-access', expires_in: 3600 } : { error: 'invalid_grant' }, b.refresh_token === 'tv-refresh' ? 200 : 400);
      return reply({ access_token: 'tv-access', refresh_token: 'tv-refresh', expires_in: 3600 });
    }
    if (url.pathname === '/youtubei/v1/player') {
      state.tv.push(['player', JSON.parse(raw), req.headers.authorization, req.headers['x-goog-visitor-id']]);
      const track = (kind) => ({ baseUrl: `https://elsewhere.example/api/stats/${kind}?docid=x&ei=E&vm=V&of=O&len=59&fexp=1&cl=2` });
      return reply({ videoDetails: { lengthSeconds: '60' }, playbackTracking: { videostatsPlaybackUrl: track('playback'), videostatsWatchtimeUrl: track('watchtime') } });
    }
    if (url.pathname.startsWith('/api/stats/')) {
      state.tv.push([url.pathname.split('/').pop(), Object.fromEntries(url.searchParams), req.headers.authorization, req.headers['x-goog-visitor-id']]);
      res.writeHead(204).end();
      return;
    }
    if (url.pathname === '/token') return reply({ access_token: 't', expires_in: 3600 });
    if (state.fail) return reply({ error: { message: 'boom' } }, 500);
    if (url.pathname === '/videos') {
      return reply({ items: url.searchParams.get('id').split(',').map((id) => ({ id, contentDetails: { duration: 'PT1M' } })) });
    }
    if (req.method === 'GET') {
      const page = Number(url.searchParams.get('pageToken') || 0); // 2 per page to exercise paging
      return reply({
        items: state.ids.slice(page, page + 2).map((id, i) => item(id, page + i)),
        nextPageToken: page + 2 < state.ids.length ? String(page + 2) : undefined,
      });
    }
    if (req.method === 'DELETE') {
      state.ids = state.ids.filter((id) => `item-${id}` !== url.searchParams.get('id'));
      res.writeHead(204).end();
      return;
    }
    const { snippet } = JSON.parse(raw);
    const id = snippet.resourceId.videoId;
    if (req.method === 'POST') state.ids.push(id);
    else {
      state.ids.splice(state.ids.indexOf(id), 1);
      state.ids.splice(snippet.position, 0, id);
    }
    return reply(item(id, state.ids.indexOf(id)));
  });
  return { state, server };
}

const listen = (server) => new Promise((r) => server.listen(0, () => r(`http://127.0.0.1:${server.address().port}`)));

export async function setup(ids, { password = '', webDir } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pie-'));
  const sample = path.join(root, 'sample.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=60',
    '-f', 'lavfi', '-i', 'sine=duration=60', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '150',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', '-movflags', '+faststart', sample]);
  const ytdlp = path.join(root, 'yt-dlp');
  fs.writeFileSync(ytdlp, `#!/bin/sh
while [ "$1" != "-o" ]; do shift; done
out=$(dirname "$2")
echo 'PIE|50|100|NA|1000|3|137'
cp '${sample}' "$out/video.mp4"
`, { mode: 0o755 });

  const fake = fakeYouTube(ids);
  const base = await listen(fake.server);
  const config = loadConfig({
    DATA_DIR: path.join(root, 'data'), VIDEOS_DIR: path.join(root, 'videos'), YTDLP_BIN: ytdlp,
    YOUTUBE_API_BASE: base, GOOGLE_OAUTH_BASE: base, PLAYLIST_ID: 'PLtest', AUTH_PASSWORD: password,
    SPONSORBLOCK_BASE: base, YOUTUBE_BASE: base,
    ...(webDir && { WEB_DIR: webDir }),
  });
  const db = openDb(config.dataDir);
  db.setSetting('refreshToken', 'r');
  const youtube = createYouTube(config, db);
  const downloader = createDownloader({ config, db });
  const library = createLibrary({ config, db, youtube, downloader });
  const pushes = [];
  const clock = { t: 1_000_000 };
  const tvauth = createTvAuth(config, db);
  const progress = createProgress({
    db, now: () => clock.t,
    push: chooseBackend({ tvauth, db, cookiePush: async (id, pos) => pushes.push([id, pos]) }),
  });
  const updater = { version: async () => 'test', update: async () => ({}) };
  const extras = createExtras({ config, db, youtube });
  const app = createApp({ config, db, youtube, library, downloader, progress, updater, extras, tvauth });
  const url = await listen(app);

  const call = async (method, route, body) => {
    const res = await fetch(url + route, {
      method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const settle = async () => {
    for (let i = 0; i < 400; i++) {
      const list = (await call('GET', '/api/videos')).body.videos;
      if (list.every((v) => ['ready', 'error', 'unavailable'].includes(v.status) && !v.previewPending)) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('downloads did not finish');
  };
  const close = async () => {
    await downloader.stop();
    app.closeAllConnections(); app.close();
    fake.server.closeAllConnections(); fake.server.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  };
  return { config, db, library, downloader, progress, pushes, clock, fake, url, call, settle, close, root };
}

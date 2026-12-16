import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup } from './helpers.js';
import { parseDuration, parseVideoId } from '../src/youtube.js';
import { parseRange } from '../src/http.js';
import { parseProgress, ytdlpArgs } from '../src/downloader.js';
import { msUntil } from '../src/scheduler.js';

const [A, B, C, D] = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'];

test('parsing helpers', () => {
  assert.equal(parseDuration('PT1H2M3S'), 3723);
  assert.equal(parseVideoId(`https://youtu.be/${A}?t=3`), A);
  assert.equal(parseVideoId(`youtube.com/shorts/${A}`), A);
  assert.equal(parseVideoId('https://example.com/watch?v=' + A), null);
  assert.deepEqual(parseRange('bytes=-10', 100), { start: 90, end: 99 });
  assert.equal(parseRange('bytes=200-', 100), false);
  assert.equal(parseProgress('PIE|5|NA|10|NA|NA|x').fraction, 0.5);
  assert.ok(ytdlpArgs({ dataDir: '/nope' }, A, '4k', '/x').some((a) => a.startsWith('res:2160')));
  assert.equal(msUntil(2, new Date(2026, 0, 1, 1, 0)), 3_600_000);
  assert.equal(msUntil(2, new Date(2026, 0, 1, 2, 0)), 86_400_000);
});

test('sync, download, stream, edit playlist, watch progress', async (t) => {
  const s = await setup([A, B, C]);
  t.after(s.close);
  const order = () => s.db.all().map((v) => v.video_id);

  await s.library.sync();
  await s.settle();
  assert.deepEqual(order(), [A, B, C]);
  const list = (await s.call('GET', '/api/videos')).body.videos;
  assert.equal(list[0].status, 'ready');
  assert.equal(list[0].height, 360);
  assert.ok(list[0].preview.urls.length >= 1);

  await t.test('range requests', async () => {
    const res = await fetch(s.url + list[0].stream, { headers: { range: 'bytes=100-199' } });
    assert.equal(res.status, 206);
    assert.equal((await res.arrayBuffer()).byteLength, 100);
    assert.match(res.headers.get('content-range'), /^bytes 100-199\//);
    assert.equal((await fetch(s.url + list[0].preview.urls[0])).status, 200);
    assert.equal((await fetch(s.url + '/..%2f..%2fdata/pielliptical.db')).status, 404);
  });

  await t.test('reorder, add, remove are written to YouTube', async () => {
    assert.equal((await s.call('POST', `/api/videos/${C}/move`, { index: 0 })).status, 200);
    assert.deepEqual(s.fake.state.ids, [C, A, B]);
    assert.deepEqual(order(), [C, A, B]);

    assert.equal((await s.call('POST', '/api/videos', { url: `https://youtu.be/${D}` })).status, 200);
    assert.equal((await s.call('POST', '/api/videos', { url: D })).status, 409);
    await s.settle();
    assert.deepEqual(s.fake.state.ids, [C, A, B, D]);

    assert.equal((await s.call('DELETE', `/api/videos/${B}`)).status, 200);
    assert.deepEqual(s.fake.state.ids, [C, A, D]);
    assert.equal(fs.existsSync(path.join(s.config.videosDir, B)), false);
  });

  await t.test('a failed listing never deletes; removal needs two misses', async () => {
    s.db.raw.exec('UPDATE videos SET added_at = 0');
    s.fake.state.fail = true;
    await assert.rejects(s.library.sync());
    assert.equal(order().length, 3);
    s.fake.state.fail = false;
    s.fake.state.ids = [C, D];
    await s.library.sync();
    assert.ok(s.db.get(A));
    await s.library.sync();
    assert.equal(s.db.get(A), undefined);
    assert.equal(fs.existsSync(path.join(s.config.videosDir, A)), false);
  });

  await t.test('progress is saved and pushed on pause, every 5 minutes, and on silence', async () => {
    const report = async (position, state) => {
      await s.call('POST', `/api/videos/${C}/progress`, { position, state });
      await s.progress.idle();
    };
    await report(5, 'playing');
    assert.equal(s.pushes.length, 0);
    assert.equal(s.db.get(C).position, 5);
    s.clock.t += 5 * 60_000;
    await report(20, 'playing');
    assert.deepEqual(s.pushes.at(-1), [C, 20]);
    await report(25, 'paused');
    assert.deepEqual(s.pushes.at(-1), [C, 25]);
    await report(30, 'playing');
    s.clock.t += 60_000;
    s.progress.sweep();
    await s.progress.idle();
    assert.deepEqual(s.pushes.at(-1), [C, 30]);
    await report(59, 'stopped');
    assert.equal(s.db.get(C).position, 0);
    assert.equal(s.db.get(C).watched, 1);
    assert.deepEqual(s.pushes.at(-1), [C, 59]);
  });

  await t.test('settings', async () => {
    assert.equal((await s.call('PUT', '/api/settings', { maxQuality: '8k' })).status, 400);
    assert.equal((await s.call('PUT', '/api/settings', { maxQuality: '4k' })).body.maxQuality, '4k');
    const change = await s.call('PUT', '/api/settings', { playlistId: 'PLother' });
    assert.equal(change.body.code, 'confirm');
  });
});

test('password and cross-origin protection', async (t) => {
  const s = await setup([], { password: 'pw' });
  t.after(s.close);
  assert.equal((await fetch(s.url + '/api/videos')).status, 401);
  const auth = `Basic ${Buffer.from('x:pw').toString('base64')}`;
  assert.equal((await fetch(s.url + '/api/videos', { headers: { authorization: auth } })).status, 200);
  const res = await fetch(s.url + '/api/sync', {
    method: 'POST', headers: { authorization: auth, origin: 'https://evil.example', 'content-type': 'application/json' },
  });
  assert.equal(res.status, 403);
});

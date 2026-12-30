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
  assert.equal(list[0].preview.width, 320);
  assert.equal(list[0].preview.count, 12);
  assert.equal(list[0].media.fps, 30);
  assert.match(list[0].media.codec, /^avc1\./);

  await t.test('details, likes, SponsorBlock, last played', async () => {
    const details = (await s.call('GET', `/api/videos/${A}/details`)).body;
    assert.equal(details.views, 1234);
    assert.equal(details.channelIcon, 'https://example/icon.jpg');
    assert.equal(details.liked, false);
    const liked = (await s.call('POST', `/api/videos/${A}/like`, { liked: true })).body;
    assert.deepEqual([liked.liked, liked.likes, s.fake.state.rating], [true, 11, 'like']);
    assert.equal((await s.call('POST', `/api/videos/${A}/like`, { liked: false })).body.likes, 10);

    const segments = async () => (await s.call('GET', `/api/videos/${A}/segments`)).body.segments;
    assert.deepEqual(await segments(), [{ start: 20, end: 30, category: 'sponsor' }]);
    await s.call('PUT', '/api/settings', { sponsorCategories: ['sponsor', 'intro'] });
    assert.equal((await segments()).length, 2);
    assert.equal(s.fake.state.sponsorQueries.length, 1); // cached
    assert.match(s.fake.state.sponsorQueries[0], /\/[0-9a-f]{4}$/);

    await s.call('POST', `/api/videos/${B}/progress`, { position: 1, state: 'playing' });
    await s.call('POST', `/api/videos/${A}/progress`, { position: 1, state: 'stopped' });
    assert.equal((await s.call('GET', '/api/videos')).body.lastPlayed, B);
  });

  await t.test('previews from older settings are rebuilt, old sheets removed', async () => {
    const dir = path.join(s.config.videosDir, A);
    fs.writeFileSync(path.join(dir, 'sheet_001.jpg'), 'old');
    s.db.update(A, { sprite: JSON.stringify({ interval: 5, cols: 5, rows: 5, width: 160, height: 90, sheets: 1 }) });
    const before = (await s.call('GET', `/api/videos/${A}`)).body;
    assert.equal(before.status, 'ready');
    assert.equal(before.previewPending, true);
    assert.equal(before.preview.width, 160); // the old set stays usable meanwhile
    assert.ok(before.preview.urls[0].endsWith('/sheet_001.jpg'));
    assert.ok(before.stream);
    s.db.update(A, { position: 0 });
    const { createDownloader } = await import('../src/downloader.js');
    const worker = createDownloader({ config: s.config, db: s.db });
    worker.kick();
    await s.settle();
    await worker.stop();
    const after = (await s.call('GET', `/api/videos/${A}`)).body;
    assert.equal(after.preview.width, 320);
    assert.equal((await fetch(s.url + after.preview.urls[0])).status, 200);
    assert.equal(fs.existsSync(path.join(dir, 'sheet_001.jpg')), false);
  });

  await t.test('range requests', async () => {
    const list = (await s.call('GET', '/api/videos')).body.videos; // sheet names change on rebuild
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
    assert.equal(fs.existsSync(path.join(s.config.videosDir, B)), true); // kept for 14 days
    assert.equal(s.db.get(B).missing_since > 0, true);
    assert.ok(!(await s.call('GET', '/api/videos')).body.videos.some((v) => v.id === B));
  });

  await t.test('files outlive the playlist entry by 14 days and come back if re-added', async () => {
    const dir = (id) => path.join(s.config.videosDir, id);
    s.db.raw.exec('UPDATE videos SET added_at = 0');
    s.fake.state.fail = true;
    await assert.rejects(s.library.sync());
    assert.equal(order().length, 3); // a failed listing changes nothing
    s.fake.state.fail = false;

    s.fake.state.ids = [C, D]; // A disappears on YouTube
    await s.library.sync();
    assert.equal(s.db.get(A).missing_since > 0, true);
    assert.ok(!order().includes(A));
    assert.ok(fs.existsSync(dir(A)));

    s.db.update(A, { missing_since: Date.now() - 13 * 86400_000 });
    await s.library.sync();
    assert.ok(fs.existsSync(dir(A))); // 13 days: still kept

    s.fake.state.ids = [C, D, A]; // added back on YouTube
    await s.library.sync();
    assert.equal(s.db.get(A).missing_since, null);
    assert.ok(order().includes(A));
    assert.equal(s.db.get(A).status, 'ready');

    s.fake.state.ids = [C, D];
    await s.library.sync();
    s.db.update(A, { missing_since: Date.now() - 15 * 86400_000 });
    s.db.update(B, { missing_since: Date.now() - 15 * 86400_000 });
    await s.library.sync();
    assert.equal(s.db.get(A), undefined);
    assert.equal(s.db.get(B), undefined);
    assert.equal(fs.existsSync(dir(A)), false);
    assert.equal(fs.existsSync(dir(B)), false);
  });

  await t.test('progress is saved and pushed on pause, every 5 minutes, and on silence', async () => {
    const report = async (position, state) => {
      await s.call('POST', `/api/videos/${C}/progress`, { position, state });
      await s.progress.idle();
    };
    await report(5, 'playing');
    assert.deepEqual(s.pushes.filter(([id]) => id === C), [[C, 5]]); // a session's first report is sent at once
    await report(9, 'playing');
    assert.equal(s.pushes.filter(([id]) => id === C).length, 1); // then only every few minutes
    assert.equal(s.db.get(C).position, 9);
    s.clock.t += 5 * 60_000;
    await report(20, 'playing');
    assert.deepEqual(s.pushes.at(-1), [C, 20]);
    await report(25, 'paused');
    assert.deepEqual(s.pushes.at(-1), [C, 25]);
    await report(25, 'paused'); // an unchanged position must not stall later pushes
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

test('watch history via a YouTube TV sign-in', async (t) => {
  const s = await setup([A]);
  t.after(s.close);
  await s.library.sync();
  await s.settle();
  s.db.setSetting('tvRefreshToken', null);
  const tv = () => s.fake.state.tv.filter((e) => e[0] !== 'token' || e[1].grant_type === 'refresh_token');

  assert.equal((await s.call('GET', '/api/settings')).body.history.connected, false);
  const flow = (await s.call('POST', '/api/history/connect', {})).body;
  assert.equal(flow.userCode, 'ABC-DEF', JSON.stringify(flow));
  for (let i = 0; i < 40 && !(await s.call('GET', '/api/settings')).body.history.connected; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal((await s.call('GET', '/api/settings')).body.history.connected, true);
  assert.deepEqual(s.fake.state.tv.find((e) => e[0] === 'device')[1].client_id, '123-abc.apps.googleusercontent.com');

  s.fake.state.tv.length = 0;
  const report = async (position, state) => { await s.call('POST', `/api/videos/${A}/progress`, { position, state }); await s.progress.idle(); };
  await report(20, 'paused');
  const sent = s.fake.state.tv.map((e) => e[0]);
  assert.deepEqual(sent.filter((x) => x !== 'token'), ['player', 'playback', 'watchtime']);
  const player = s.fake.state.tv.find((e) => e[0] === 'player');
  assert.equal(player[1].context.client.clientName, 'TVHTML5');
  assert.equal(player[2], 'Bearer tv-access');
  assert.match(player[1].cpn, /^[\w-]{16}$/);
  assert.equal(player[3], 'VISITOR1'); // visitor id from the TV page, as a header and in the body
  assert.equal(player[1].context.client.visitorData, 'VISITOR1');
  const watch = s.fake.state.tv.find((e) => e[0] === 'watchtime');
  assert.equal(watch[2], 'Bearer tv-access');
  assert.equal(watch[3], 'VISITOR1');
  assert.equal(watch[1].cpn, player[1].cpn); // the same nonce as the player request
  assert.equal(s.fake.state.tv.find((e) => e[0] === 'playback')[1].cpn, player[1].cpn);
  // Built by hand with only the expected parameters; YouTube's own extras (fexp, cl) are not forwarded.
  assert.deepEqual(Object.keys(watch[1]).sort(), ['cmt', 'cpn', 'docid', 'ei', 'et', 'len', 'ns', 'of', 'prettyPrint', 'st', 'ver', 'vm']);
  assert.deepEqual([watch[1].cmt, watch[1].st, watch[1].et, watch[1].ei, watch[1].vm, watch[1].of, watch[1].len, watch[1].ns, watch[1].ver],
    ['20', '0', '20', 'E', 'V', 'O', '60', 'yt', '2']); // len from the player response (60), not YouTube's address (59)
  assert.equal(s.db.get(A).youtube_error, null);

  s.fake.state.tv.length = 0;
  await report(40, 'paused'); // same record: watch time only, continuing from 20
  assert.deepEqual(s.fake.state.tv.map((e) => e[0]), ['watchtime']);
  assert.deepEqual([s.fake.state.tv[0][1].st, s.fake.state.tv[0][1].et], ['20', '40']);

  s.fake.state.tv.length = 0;
  await report(59, 'stopped'); // within the last 5%: the short "fully watched" form
  assert.deepEqual(s.fake.state.tv.map((e) => e[0]), ['playback', 'watchtime']);
  const [short, shortTime] = s.fake.state.tv;
  assert.deepEqual([short[1].final, short[1].cmt, short[1].len], ['1', undefined, undefined]);
  assert.deepEqual([shortTime[1].final, shortTime[1].st, shortTime[1].et, shortTime[1].cmt], ['1', '60', '60', undefined]);

  await s.call('POST', '/api/history/disconnect', {});
  assert.equal((await s.call('GET', '/api/settings')).body.history.connected, false);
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

test('volume normalisation: measured loudness becomes a gain towards one fixed target', async (t) => {
  const { execFileSync } = await import('node:child_process');
  const os = await import('node:os');
  const { measureLoudness, audioGain, parseEbur128 } = await import('../src/loudness.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pie-loud-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const make = (name, volume) => {
    const file = path.join(dir, name);
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8',
      '-af', `volume=${volume}dB`, '-c:a', 'aac', '-b:a', '256k', file]);
    return file;
  };
  const config = { ffmpeg: 'ffmpeg' };

  // Two files exactly 6 dB apart measure 6 LU apart.
  const quiet = await measureLoudness(config, make('quiet.m4a', 0));
  const loud = await measureLoudness(config, make('loud.m4a', 6));
  assert.ok(Number.isFinite(quiet.integrated) && Number.isFinite(loud.integrated));
  assert.ok(Math.abs(loud.integrated - quiet.integrated - 6) < 0.2, `${quiet.integrated} -> ${loud.integrated}`);

  // Gain is against the absolute target, so both files end up at the same level.
  const target = -14;
  const gq = audioGain(JSON.stringify(quiet), target);
  const gl = audioGain(JSON.stringify(loud), target);
  assert.ok(Math.abs(quiet.integrated + gq - target) < 0.15, `quiet ${quiet.integrated} + ${gq}`);
  assert.ok(Math.abs(loud.integrated + gl - target) < 0.15, `loud ${loud.integrated} + ${gl}`);

  // A file that is already at the target is left alone, and no audio means no gain.
  assert.equal(audioGain(JSON.stringify({ v: 2, integrated: -14.1, peak: -3 }), target), 0);
  assert.equal(audioGain(JSON.stringify({ v: 2, integrated: null }), target), 0);
  assert.equal(audioGain(null, target), 0);
  // Boosts keep the true peak under -1 dBTP; cuts are not limited that way.
  assert.equal(audioGain(JSON.stringify({ v: 2, integrated: -24, peak: -4 }), target), 3);
  assert.equal(audioGain(JSON.stringify({ v: 2, integrated: -8, peak: -0.5 }), target), -6);
  // Absurd values are clamped.
  assert.equal(audioGain(JSON.stringify({ v: 2, integrated: -60, peak: -60 }), target), 12);
  // A missing audio stream, or a file ffmpeg cannot read, is "no loudness", not an error.
  const silent = path.join(dir, 'video-only.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:duration=1', '-c:v', 'libx264', silent]);
  assert.equal((await measureLoudness(config, silent)).integrated, null);
  assert.equal((await measureLoudness(config, path.join(dir, 'missing.mp4'))).integrated, null);
  assert.equal(parseEbur128('nothing useful'), null);
  assert.deepEqual(parseEbur128('[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -23.4 LUFS\n    Threshold: -33.4 LUFS\n\n  Loudness range:\n    LRA:         7.0 LU\n\n  True peak:\n    Peak:       -2.5 dBFS\n'),
    { integrated: -23.4, range: 7, peak: -2.5 });
  // Failures say why.
  assert.match((await measureLoudness(config, path.join(dir, 'missing.mp4'))).error, /ffmpeg exited/);
  assert.equal((await measureLoudness(config, make('ok.m4a', 0))).error, undefined);
});

test('downloads are measured, the API carries the gain, and the setting turns it off', async (t) => {
  const s = await setup([A]);
  t.after(s.close);
  await s.library.sync();
  await s.settle();

  const stored = JSON.parse(s.db.get(A).loudness);
  assert.ok(Number.isFinite(stored.integrated), 'loudness measured during the download');
  const gain = (await s.call('GET', `/api/videos/${A}`)).body.audioGain;
  // The sample is a quiet sine (about -21 LUFS), so it is brought up to the -14 LUFS target.
  assert.ok(gain > 5 && gain < 9, `gain ${gain}`);
  assert.ok(Math.abs(stored.integrated + gain + 14) < 0.2);
  assert.equal((await s.call('GET', '/api/videos')).body.videos[0].audioGain, gain);
  const audio = (await s.call('GET', `/api/videos/${A}`)).body.audio;
  assert.equal(audio.enabled, true);
  assert.equal(audio.target, -14);
  assert.equal(audio.loudness, stored.integrated);

  assert.equal((await s.call('GET', '/api/settings')).body.normalizeAudio, true);
  assert.match((await s.call('GET', '/api/settings')).body.version, /^\d+\.\d+\.\d+$/);
  assert.equal((await s.call('PUT', '/api/settings', { normalizeAudio: 'yes' })).status, 400);
  assert.equal((await s.call('PUT', '/api/settings', { normalizeAudio: false })).body.normalizeAudio, false);
  assert.equal((await s.call('GET', `/api/videos/${A}`)).body.audioGain, 0);
  assert.equal((await s.call('GET', `/api/videos/${A}`)).body.audio.enabled, false);
  await s.call('PUT', '/api/settings', { normalizeAudio: true });

  // A video downloaded before this feature is measured by the background worker.
  s.db.update(A, { loudness: null });
  s.downloader.kick();
  for (let i = 0; i < 200 && !s.db.get(A).loudness; i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(Number.isFinite(JSON.parse(s.db.get(A).loudness).integrated), 'backfilled');
});

test('volume is remembered per channel name', async (t) => {
  const s = await setup([A, B]);
  t.after(s.close);
  await s.library.sync();
  await s.settle();
  const channel = s.db.get(A).channel;
  const volumeOf = async (id) => (await s.call('GET', `/api/videos/${id}`)).body.volume;
  assert.equal(await volumeOf(A), null);

  assert.equal((await s.call('PUT', '/api/channel-volume', { channel, volume: 0.6 })).body.volume, 0.6);
  // Every video of that channel, including ones added later, gets it.
  assert.equal(await volumeOf(A), 0.6);
  assert.equal(await volumeOf(B), s.db.get(B).channel === channel ? 0.6 : null);
  assert.deepEqual((await s.call('GET', '/api/videos')).body.videos.filter((v) => v.channel === channel).map((v) => v.volume),
    s.db.all().filter((v) => v.channel === channel).map(() => 0.6));

  assert.equal((await s.call('PUT', '/api/channel-volume', { channel, volume: 1.5 })).status, 400);
  assert.equal((await s.call('PUT', '/api/channel-volume', { channel: '', volume: 0.5 })).status, 400);
  assert.equal((await s.call('PUT', '/api/channel-volume', { channel, volume: '0.5' })).status, 400);
  assert.equal(await volumeOf(A), 0.6);
  // Back to full volume forgets the entry.
  await s.call('PUT', '/api/channel-volume', { channel, volume: 1 });
  assert.equal(await volumeOf(A), null);
});

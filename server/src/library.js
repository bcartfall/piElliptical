// Keeps the database and video files in step with the YouTube playlist.
import fs from 'node:fs/promises';
import path from 'node:path';
import { YouTubeError, parseVideoId } from './youtube.js';

const TOMBSTONE_MS = 3 * 60_000; // YouTube listings can lag behind our own edits
const ADD_GRACE_MS = 3 * 60_000;
/** How long a video's files are kept after it leaves the playlist, in case it is added back. */
export const RETENTION_MS = 14 * 24 * 60 * 60_000;

export function createLibrary({ config, db, youtube, downloader }) {
  let chain = Promise.resolve();
  /** Serialise everything that reads or writes the playlist. */
  const locked = (fn) => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };
  const removed = new Map(); // videoId -> time removed here
  const state = { lastSync: null, error: null };

  const playlistId = () => db.getSetting('playlistId', config.playlistId);
  const requirePlaylist = () => {
    const id = playlistId();
    if (!id) throw new YouTubeError('No playlist set. Add its ID or URL in Settings.', 409);
    return id;
  };

  async function deleteVideo(id) {
    await downloader.cancel(id);
    db.remove(id);
    await fs.rm(path.join(config.videosDir, id), { recursive: true, force: true });
  }

  /** Take a video out of the list but keep its files and progress for RETENTION_MS. */
  async function hideVideo(id) {
    await downloader.cancel(id);
    const row = db.get(id);
    // A download cut short starts over if the video comes back.
    const reset = ['ready', 'unavailable'].includes(row.status) ? {} : { status: 'queued', progress: 0, speed: null, eta: null };
    db.update(id, { ...reset, missing_since: Date.now() });
  }

  async function syncNow() {
    const items = await youtube.listPlaylist(requirePlaylist());
    for (const [id, at] of removed) if (Date.now() - at > TOMBSTONE_MS) removed.delete(id);

    const byId = new Map();
    for (const item of items) {
      if (!removed.has(item.videoId) && !byId.has(item.videoId)) byId.set(item.videoId, item);
    }

    const fresh = [...byId.values()].filter((i) => !db.get(i.videoId)); // hidden rows are restored below
    const lengths = fresh.length ? await youtube.durations(fresh.map((i) => i.videoId)) : new Map();
    for (const item of fresh) db.insert({ ...item, duration: lengths.get(item.videoId) ?? 0 });

    for (const row of db.every()) {
      const item = byId.get(row.video_id);
      if (item) {
        const fields = { playlist_index: item.index, missing_since: null };
        if (!item.unavailable) {
          Object.assign(fields, { title: item.title, channel: item.channel, thumbnail_url: item.thumbnail });
          if (row.status === 'unavailable') fields.status = 'queued';
        }
        db.update(row.video_id, fields);
      } else if (row.missing_since === null) {
        if (Date.now() - row.added_at > ADD_GRACE_MS) await hideVideo(row.video_id);
      } else if (Date.now() - row.missing_since >= RETENTION_MS) {
        await deleteVideo(row.video_id);
      }
    }
    downloader.kick();
  }

  return {
    state,
    playlistId,

    sync: () => locked(async () => {
      try {
        await syncNow();
        state.lastSync = Date.now();
        state.error = null;
      } catch (e) {
        state.error = e.message;
        throw e;
      }
    }),

    add: (input) => locked(async () => {
      const videoId = parseVideoId(input);
      if (!videoId) throw new YouTubeError('That is not a YouTube video URL or ID.', 400);
      const playlist = requirePlaylist();
      const existing = db.get(videoId);
      if (existing && existing.missing_since === null) throw new YouTubeError('That video is already in the list.', 409);
      const res = await youtube.add(playlist, videoId);
      removed.delete(videoId);
      if (existing) { // still within the retention period: files and progress are intact
        db.update(videoId, { missing_since: null, playlist_index: res.snippet?.position ?? db.all().length });
        downloader.kick();
        return db.get(videoId);
      }
      const s = res.snippet ?? {};
      const lengths = await youtube.durations([videoId]).catch(() => new Map());
      db.insert({
        videoId,
        title: s.title ?? videoId,
        channel: s.videoOwnerChannelTitle ?? '',
        thumbnail: s.thumbnails?.high?.url,
        index: s.position ?? db.all().length,
        duration: lengths.get(videoId) ?? 0,
      });
      downloader.kick();
      return db.get(videoId);
    }),

    remove: (videoId) => locked(async () => {
      if (!db.get(videoId)) throw new YouTubeError('No such video.', 404);
      const items = await youtube.listPlaylist(requirePlaylist());
      for (const item of items.filter((i) => i.videoId === videoId)) await youtube.remove(item.itemId);
      removed.set(videoId, Date.now());
      await hideVideo(videoId);
    }),

    move: (videoId, toIndex) => locked(async () => {
      const rows = db.all();
      const from = rows.findIndex((r) => r.video_id === videoId);
      if (from < 0) throw new YouTubeError('No such video.', 404);
      const to = Math.max(0, Math.min(rows.length - 1, Math.trunc(toIndex)));
      if (to === from) return;
      const playlist = requirePlaylist();
      const items = await youtube.listPlaylist(playlist);
      const item = items.find((i) => i.videoId === videoId);
      // Use the YouTube position of the video now at the destination; it can differ if there are duplicates.
      const target = items.find((i) => i.videoId === rows[to].video_id);
      if (!item || !target) throw new YouTubeError('The playlist changed on YouTube. Try again after the next sync.', 409);
      await youtube.move(playlist, item, target.index);
      rows.splice(to, 0, rows.splice(from, 1)[0]);
      rows.forEach((r, i) => db.update(r.video_id, { playlist_index: i }));
    }),
  };
}

// Per-video extras: YouTube details and likes, and SponsorBlock segments. All cached in the DB.
import crypto from 'node:crypto';

export const CATEGORIES = ['sponsor', 'selfpromo', 'interaction', 'intro', 'outro', 'preview', 'music_offtopic', 'filler'];
export const DEFAULT_CATEGORIES = ['sponsor', 'selfpromo', 'interaction'];
const DETAILS_TTL = 60 * 60_000;
const SEGMENTS_TTL = 12 * 60 * 60_000;

export function createExtras({ config, db, youtube }) {
  const find = (id) => {
    const row = db.get(id);
    if (!row) throw Object.assign(new Error('No such video.'), { status: 404 });
    return row;
  };

  async function fetchSegments(videoId) {
    // Only a hash prefix is sent, so SponsorBlock cannot tell which video is being watched.
    const prefix = crypto.createHash('sha256').update(videoId).digest('hex').slice(0, 4);
    const url = `${config.sponsorBase}/api/skipSegments/${prefix}?categories=${encodeURIComponent(JSON.stringify(CATEGORIES))}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`SponsorBlock error ${res.status}`);
    const match = (await res.json()).find((v) => v.videoID === videoId);
    return (match?.segments ?? [])
      .filter((s) => (s.actionType ?? 'skip') === 'skip' && s.segment[1] > s.segment[0])
      .map((s) => ({ start: s.segment[0], end: s.segment[1], category: s.category }))
      .sort((a, b) => a.start - b.start);
  }

  return {
    async details(id) {
      const row = find(id);
      const cached = row.info && JSON.parse(row.info);
      if (cached && Date.now() - row.info_at < DETAILS_TTL) return cached;
      try {
        const info = await youtube.details(id);
        db.update(id, { info: JSON.stringify(info), info_at: Date.now() });
        return info;
      } catch (e) {
        return cached ?? { channelName: row.channel, error: e.message };
      }
    },

    async like(id, liked) {
      const row = find(id);
      await youtube.rate(id, liked);
      const info = row.info ? JSON.parse(row.info) : await this.details(id);
      if (info.liked !== liked && info.likes != null) info.likes = Math.max(0, info.likes + (liked ? 1 : -1));
      info.liked = liked;
      // A half-filled entry (details lookup failed) is not worth caching.
      if (!info.error) db.update(id, { info: JSON.stringify(info), info_at: Date.now() });
      return info;
    },

    async segments(id) {
      const row = find(id);
      let all = row.segments && JSON.parse(row.segments);
      if (!all || Date.now() - row.segments_at > SEGMENTS_TTL) {
        try {
          all = await fetchSegments(id);
          db.update(id, { segments: JSON.stringify(all), segments_at: Date.now() });
        } catch (e) {
          console.warn(e.message);
          all ??= [];
        }
      }
      const wanted = db.getSetting('sponsorCategories', DEFAULT_CATEGORIES);
      return { segments: all.filter((s) => wanted.includes(s.category)) };
    },
  };
}

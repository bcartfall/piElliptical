// YouTube Data API v3 + Google OAuth device flow, using native fetch.
const SCOPE = 'https://www.googleapis.com/auth/youtube';

export class YouTubeError extends Error {
  constructor(message, status = 502, reason = '') {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

export function createYouTube(config, db) {
  let access = null; // { token, expires }
  let pending = null; // device flow in progress

  async function oauthPost(path, params) {
    const res = await fetch(`${config.oauthBase}${path}`, {
      method: 'POST',
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(20_000),
    });
    return { ok: res.ok, body: await res.json().catch(() => ({})) };
  }

  async function accessToken() {
    if (access && access.expires > Date.now() + 60_000) return access.token;
    const refresh = db.getSetting('refreshToken');
    if (!refresh) throw new YouTubeError('YouTube is not connected. Connect it in Settings.', 409);
    const { ok, body } = await oauthPost('/token', {
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: refresh,
      grant_type: 'refresh_token',
    });
    if (!ok) throw new YouTubeError(`Google sign-in expired (${body.error || 'unknown'}). Reconnect in Settings.`, 409);
    access = { token: body.access_token, expires: Date.now() + body.expires_in * 1000 };
    return access.token;
  }

  async function api(method, resource, query = {}, body) {
    const url = new URL(`${config.apiBase}/${resource}`);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, v);
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${await accessToken()}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 204) return null;
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = json.error?.errors?.[0]?.reason ?? '';
      const message = reason === 'manualSortRequired'
        ? 'Set the playlist sort order to "Manual" on YouTube to allow reordering.'
        : reason === 'quotaExceeded'
          ? 'YouTube API daily quota is used up. It resets at midnight Pacific time.'
          : json.error?.message || `YouTube API error ${res.status}`;
      throw new YouTubeError(message, 502, reason);
    }
    return json;
  }

  async function durations(ids) {
    const out = new Map();
    for (let i = 0; i < ids.length; i += 50) {
      const json = await api('GET', 'videos', { part: 'contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
      for (const item of json.items) out.set(item.id, parseDuration(item.contentDetails.duration));
    }
    return out;
  }

  return {
    connected: () => Boolean(db.getSetting('refreshToken')),
    pendingAuth: () => pending && { userCode: pending.userCode, verificationUrl: pending.verificationUrl, error: pending.error },

    async startAuth() {
      if (!config.clientId || !config.clientSecret) {
        throw new YouTubeError('Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the server first.', 409);
      }
      const { ok, body } = await oauthPost('/device/code', { client_id: config.clientId, scope: SCOPE });
      if (!ok) throw new YouTubeError(body.error_description || body.error || 'Could not start sign-in');
      const flow = { userCode: body.user_code, verificationUrl: body.verification_url, error: null };
      pending = flow;
      let interval = (body.interval ?? 5) * 1000;
      const deadline = Date.now() + body.expires_in * 1000;
      const poll = async () => {
        if (pending !== flow) return;
        if (Date.now() > deadline) { flow.error = 'Code expired'; return; }
        try {
          const r = await oauthPost('/token', {
            client_id: config.clientId,
            client_secret: config.clientSecret,
            device_code: body.device_code,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          });
          if (r.ok) {
            db.setSetting('refreshToken', r.body.refresh_token);
            access = null;
            pending = null;
            return;
          }
          if (r.body.error === 'slow_down') interval += 5000;
          else if (r.body.error !== 'authorization_pending') { flow.error = r.body.error; return; }
        } catch (e) {
          flow.error = e.message;
          return;
        }
        setTimeout(poll, interval).unref();
      };
      setTimeout(poll, interval).unref();
      return this.pendingAuth();
    },

    disconnect() {
      db.setSetting('refreshToken', null);
      access = null;
      pending = null;
    },

    /** Full playlist listing. Throws on any failed page so a partial list is never acted on. */
    async listPlaylist(playlistId) {
      const items = [];
      let pageToken;
      do {
        const json = await api('GET', 'playlistItems', {
          part: 'snippet,status', playlistId, maxResults: 50, pageToken,
        });
        for (const it of json.items) {
          const s = it.snippet;
          const thumb = s.thumbnails?.maxres ?? s.thumbnails?.high ?? s.thumbnails?.medium ?? s.thumbnails?.default;
          items.push({
            itemId: it.id,
            videoId: s.resourceId.videoId,
            title: s.title,
            channel: s.videoOwnerChannelTitle ?? '',
            thumbnail: thumb?.url ?? null,
            index: s.position,
            // Deleted or other people's private videos stay listed but cannot be downloaded.
            unavailable: !s.videoOwnerChannelTitle,
          });
        }
        pageToken = json.nextPageToken;
      } while (pageToken);
      return items;
    },
    durations,
    /** Title-page facts for one video, plus the channel icon and this account's like. */
    async details(videoId) {
      const video = (await api('GET', 'videos', { part: 'snippet,statistics', id: videoId })).items[0];
      if (!video) throw new YouTubeError('YouTube has no details for this video.', 404);
      const s = video.snippet;
      const channel = (await api('GET', 'channels', { part: 'snippet', id: s.channelId })).items[0];
      const rating = (await api('GET', 'videos/getRating', { id: videoId })).items[0]?.rating;
      const icons = channel?.snippet.thumbnails;
      const count = (v) => (v === undefined ? null : Number(v)); // owners can hide counts
      return {
        channelName: s.channelTitle,
        channelIcon: (icons?.medium ?? icons?.default)?.url ?? null,
        views: count(video.statistics.viewCount),
        likes: count(video.statistics.likeCount),
        publishedAt: s.publishedAt ?? null,
        description: s.description ?? '',
        liked: rating === 'like',
      };
    },
    rate: (videoId, liked) => api('POST', 'videos/rate', { id: videoId, rating: liked ? 'like' : 'none' }),
    add: (playlistId, videoId) => api('POST', 'playlistItems', { part: 'snippet' }, {
      snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } },
    }),
    remove: (itemId) => api('DELETE', 'playlistItems', { id: itemId }),
    move: (playlistId, item, position) => api('PUT', 'playlistItems', { part: 'snippet' }, {
      id: item.itemId,
      snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId: item.videoId }, position },
    }),
  };
}

export function parseDuration(iso = '') {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso);
  if (!m) return 0;
  const [d, h, min, s] = m.slice(1).map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

export function parseVideoId(input = '') {
  const text = String(input).trim();
  if (/^[\w-]{11}$/.test(text)) return text;
  try {
    const url = new URL(text.includes('://') ? text : `https://${text}`);
    const host = url.hostname.replace(/^(www|m|music)\./, '');
    let id = null;
    if (host === 'youtu.be') id = url.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com') {
      id = url.searchParams.get('v') ?? /^\/(?:shorts|live|embed)\/([^/]+)/.exec(url.pathname)?.[1];
    }
    return /^[\w-]{11}$/.test(id ?? '') ? id : null;
  } catch {
    return null;
  }
}

export function parsePlaylistId(input = '') {
  const text = String(input).trim();
  try {
    const list = new URL(text).searchParams.get('list');
    if (list) return list;
  } catch { /* not a URL */ }
  return /^[\w-]*$/.test(text) ? text : null;
}

// Sign in as a YouTube TV device and report watch progress with the
// account's bearer token. Cookies are not involved, so they cannot expire in a day.
import crypto from 'node:crypto';

const SCOPE = 'http://gdata.youtube.com https://www.googleapis.com/auth/youtube-paid-content';
const GRANT_DEVICE = 'http://oauth.net/grant_type/device/1.0';
const RENEW_MS = 30 * 60_000; // start a fresh watch record after this long, as the TV app does
const CPN_ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
export const TV_UA = 'Mozilla/5.0 (ChromiumStylePlatform) Cobalt/25.lts.30.1034943-gold (unlike Gecko), Unknown_TV_Unknown_0/Unknown (Unknown, Unknown)';

const cpn = () => Array.from({ length: 16 }, () => CPN_ALPHABET[crypto.randomInt(64)]).join('');

export function createTvAuth(config, db) {
  const base = config.youtubeBase;
  const records = new Map(); // videoId -> { cpn, urls, last, at }
  let client = null; // { id, secret }
  let visitor = db.getSetting('tvVisitorData'); // identifies this "TV"; sent with every request, as the TV app does
  let access = null;
  let pending = null;

  async function post(url, body, headers = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': TV_UA, ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  }

  /** The TV app's OAuth client is embedded in its script; read it from there. */
  async function tvClient() {
    if (client) return client;
    const get = async (url) => {
      const res = await fetch(url, { headers: { 'user-agent': TV_UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`YouTube TV page returned ${res.status}`);
      return res.text();
    };
    const page = await get(`${base}/tv`);
    const seen = /"visitorData":"(.*?)"/.exec(page)?.[1];
    if (seen && !visitor) db.setSetting('tvVisitorData', (visitor = seen));
    const src = /id="base-js" src="(.*?)"/.exec(page)?.[1] ?? /\.src = '(.*?m=base)'/.exec(page)?.[1];
    if (!src) throw new Error('Could not find the YouTube TV script. YouTube may have changed.');
    const script = await get(new URL(src, base).href);
    const m = /clientId:"([-\w]+\.apps\.googleusercontent\.com)",\n?[$\w]+:"(\w+)"/.exec(script);
    if (!m) throw new Error('Could not read the YouTube TV sign-in details. YouTube may have changed.');
    client = { id: m[1], secret: m[2] };
    return client;
  }

  async function accessToken() {
    if (access && access.expires > Date.now() + 60_000) return access.token;
    const refresh = db.getSetting('tvRefreshToken');
    if (!refresh) throw new Error('YouTube watch history is not connected. Connect it in Settings.');
    const c = await tvClient();
    const r = await post(`${base}/o/oauth2/token`, {
      refresh_token: refresh, client_id: c.id, client_secret: c.secret, grant_type: 'refresh_token',
    });
    if (!r.ok) {
      if (r.body.error === 'invalid_client') client = null; // the embedded client changed; read it again
      throw new Error(`YouTube sign-in expired (${r.body.error ?? r.status}). Reconnect in Settings.`);
    }
    access = { token: r.body.access_token, expires: Date.now() + r.body.expires_in * 1000 };
    return access.token;
  }

  /** The nonce goes in this request and on every ping; that is what ties the pings to this playback. */
  async function watchUrls(videoId, token, nonce) {
    await tvClient(); // also reads the visitor id
    const version = config.tvClientVersion;
    const r = await post(`${base}/youtubei/v1/player?prettyPrint=false`, {
      context: {
        client: { clientName: 'TVHTML5', clientVersion: version, hl: 'en', gl: 'US', acceptLanguage: 'en', acceptRegion: 'US', utcOffsetMinutes: 0, ...(visitor && { visitorData: visitor }) },
        user: { enableSafetyMode: false, lockedSafetyMode: false },
      },
      videoId,
      cpn: nonce,
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS', signatureTimestamp: config.tvSignatureTimestamp } },
      racyCheckOk: true,
      contentCheckOk: true,
    }, {
      authorization: `Bearer ${token}`,
      ...(visitor && { 'x-goog-visitor-id': visitor }),
      origin: base, referer: `${base}/tv`,
      'x-youtube-client-name': '7', 'x-youtube-client-version': version,
    });
    const t = r.body.playbackTracking;
    const watchUrl = t?.videostatsWatchtimeUrl?.baseUrl;
    if (!watchUrl || !t?.videostatsPlaybackUrl?.baseUrl) {
      const why = r.body.playabilityStatus?.reason ?? r.body.error?.message ?? `status ${r.status}`;
      throw new Error(`YouTube gave no tracking address (${why}).`);
    }
    // Only these three values are taken from YouTube's address; the rest of the ping is built by hand.
    const q = new URL(watchUrl).searchParams;
    const [ei, vm, of] = [q.get('ei'), q.get('vm'), q.get('of')];
    if (!ei || !vm || !of) throw new Error('YouTube tracking address is missing ei, vm or of. YouTube may have changed.');
    const len = Number(r.body.videoDetails?.lengthSeconds) || Number(q.get('len')) || 0;
    return { ei, vm, of, len };
  }

  async function hit(kind, params, token) {
    const url = new URL(`${base}/api/stats/${kind}`);
    for (const [k, v] of Object.entries({ ns: 'yt', ver: 2, prettyPrint: false, ...params })) url.searchParams.set(k, String(v));
    const headers = { authorization: `Bearer ${token}`, 'user-agent': TV_UA, referer: `${base}/tv`, ...(visitor && { 'x-goog-visitor-id': visitor }) };
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) });
    console.log(`watch history: ${kind} cmt=${params.cmt ?? '-'} st=${params.st ?? '-'} et=${params.et ?? '-'}${params.final ? ' final' : ''} -> ${res.status}`);
    if (!res.ok) throw new Error(`YouTube rejected the progress update (${res.status}).`);
  }

  return {
    connected: () => Boolean(db.getSetting('tvRefreshToken')),
    pending: () => pending && { userCode: pending.userCode, verificationUrl: pending.verificationUrl, error: pending.error },

    async start() {
      const c = await tvClient();
      let deviceId = db.getSetting('tvDeviceId');
      if (!deviceId) db.setSetting('tvDeviceId', (deviceId = crypto.randomBytes(8).toString('hex')));
      const r = await post(`${base}/o/oauth2/device/code`, { client_id: c.id, device_id: deviceId, model_name: 'ytlr::', scope: SCOPE });
      if (!r.ok) throw new Error(r.body.error_description || r.body.error || 'Could not start YouTube sign-in');
      const flow = { userCode: r.body.user_code, verificationUrl: r.body.verification_url, error: null };
      pending = flow;
      let interval = (r.body.interval ?? 5) * 1000;
      const deadline = Date.now() + (r.body.expires_in ?? 600) * 1000;
      const poll = async () => {
        if (pending !== flow) return;
        if (Date.now() > deadline) { flow.error = 'Code expired'; return; }
        try {
          const t = await post(`${base}/o/oauth2/token`, { code: r.body.device_code, client_id: c.id, client_secret: c.secret, grant_type: GRANT_DEVICE });
          if (t.ok && t.body.refresh_token) {
            db.setSetting('tvRefreshToken', t.body.refresh_token);
            access = null;
            pending = null;
            return;
          }
          if (t.body.error === 'slow_down') interval += 5000;
          else if (t.body.error !== 'authorization_pending') { flow.error = t.body.error ?? `status ${t.status}`; return; }
        } catch (e) {
          flow.error = e.message;
          return;
        }
        setTimeout(poll, interval).unref();
      };
      setTimeout(poll, interval).unref();
      return this.pending();
    },

    disconnect() {
      db.setSetting('tvRefreshToken', null);
      access = null;
      pending = null;
      records.clear();
      visitor = null;
      db.setSetting('tvVisitorData', null);
    },

    /**
     * Record `position` seconds of the video as watched. The sequence, parameters and the 5% "fully
     * watched" rule follow the open-source MediaServiceCore client (TrackingService).
     */
    async push(videoId, position, length) {
      const token = await accessToken();
      let rec = records.get(videoId);
      if (!rec || Date.now() - rec.at > RENEW_MS) {
        const nonce = cpn();
        rec = { ...(await watchUrls(videoId, token, nonce)), cpn: nonce, last: null, at: Date.now(), fresh: true };
        records.set(videoId, rec);
      }
      const len = rec.len || length;
      const ids = { docid: videoId, cpn: rec.cpn, ei: rec.ei, vm: rec.vm, of: rec.of };

      if (len > 0 && len - position < len * 0.05) { // almost watched: mark as fully watched
        await hit('playback', { ...ids, final: 1 }, token);
        await hit('watchtime', { ...ids, final: 1, st: len, et: len }, token);
        rec.last = len;
        return;
      }
      const start = rec.last ?? (position < 180 ? 0 : position);
      if (rec.fresh) {
        await hit('playback', { ...ids, len, cmt: start }, token);
        rec.fresh = false;
      }
      await hit('watchtime', { ...ids, len, st: start, et: position, cmt: position }, token);
      rec.last = position;
    },
  };
}

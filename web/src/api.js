export async function api(method, path, body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body || method !== 'GET' ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(json.error || `Request failed (${res.status})`), { code: json.code });
  return json;
}

export function time(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const mm = String(Math.floor(s / 60) % 60).padStart(s >= 3600 ? 2 : 1, '0');
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
}

export const bytes = (n) => (!n ? '' : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);

/** Height/fps/codec/bitrate, e.g. 1080p/60/AV01.0.09M.08/3M */
export function quality(media) {
  if (!media) return '';
  const { height, fps, codec, bitrate } = media;
  const rate = !bitrate ? null : bitrate >= 1e6 ? `${Number((bitrate / 1e6).toFixed(1))}M` : `${Math.round(bitrate / 1e3)}K`;
  return [height && `${height}p`, fps && Math.round(fps), codec?.toUpperCase(), rate].filter(Boolean).join('/');
}

export const compact = (n) => (n == null ? '' : new Intl.NumberFormat('en', { notation: 'compact' }).format(n));

export const CATEGORY = {
  sponsor: { label: 'Sponsor', color: '#00d400' },
  selfpromo: { label: 'Self-promotion', color: '#ffff00' },
  interaction: { label: 'Like and subscribe reminder', color: '#cc00ff' },
  intro: { label: 'Intro', color: '#00ffff' },
  outro: { label: 'Outro', color: '#0202ed' },
  preview: { label: 'Preview or recap', color: '#008fd6' },
  music_offtopic: { label: 'Non-music part of a music video', color: '#ff9900' },
  filler: { label: 'Filler tangent', color: '#7300ff' },
};

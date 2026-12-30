// Audio loudness: measured once per video (EBU R128 integrated loudness, via ffmpeg), turned into
// a playback gain against one fixed target, so every video lands at the same natural level
// whatever else is in the library.
import { spawn } from 'node:child_process';

export const LOUDNESS_VERSION = 1;
// YouTube's own reference level, so videos sound as they do in the YouTube app.
export const DEFAULT_TARGET = -14;
const MAX_CUT = -20;
const MAX_BOOST = 12;
const TRUE_PEAK_CEILING = -1; // dBTP kept free when boosting
const IGNORE_BELOW = 0.3; // dB; smaller corrections are not worth touching the audio path

/** Pull the summary numbers out of ffmpeg's ebur128 report. */
export function parseEbur128(stderr) {
  const summary = stderr.slice(stderr.lastIndexOf('Summary:'));
  const pick = (re) => {
    const m = summary.match(re);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) ? n : null; // "-inf" (silence) is not finite
  };
  return {
    integrated: pick(/Integrated loudness:\s*I:\s*(-?[\d.]+|-?inf) LUFS/),
    range: pick(/Loudness range:\s*LRA:\s*(-?[\d.]+|-?inf) LU/),
    peak: pick(/True peak:\s*Peak:\s*(-?[\d.]+|-?inf) dBFS/),
  };
}

/** Never throws: a failed or audio-less measurement is stored as "no loudness" and not retried. */
export function measureLoudness(config, file, { onChild } = {}) {
  return new Promise((resolve) => {
    const none = { v: LOUDNESS_VERSION, integrated: null, peak: null, range: null };
    let child;
    try {
      child = spawn(config.ffmpeg, [
        '-hide_banner', '-nostats', '-nostdin', '-i', file, '-vn',
        '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-',
      ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch { return resolve(none); }
    onChild?.(child);
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-8000); });
    child.on('error', () => resolve(none));
    child.on('close', (code) => resolve(code === 0 ? { v: LOUDNESS_VERSION, ...parseEbur128(err) } : none));
  });
}

/** Gain in dB to apply at playback, or 0. `loudness` is the stored JSON text (or null). */
export function audioGain(loudness, target = DEFAULT_TARGET) {
  let l;
  try { l = loudness && JSON.parse(loudness); } catch { return 0; }
  if (!l || !Number.isFinite(l.integrated)) return 0;
  let gain = Math.min(MAX_BOOST, Math.max(MAX_CUT, target - l.integrated));
  // A boost must not push the loudest moment into clipping.
  if (gain > 0 && Number.isFinite(l.peak)) gain = Math.min(gain, TRUE_PEAK_CEILING - l.peak);
  gain = Math.round(gain * 10) / 10;
  return Math.abs(gain) < IGNORE_BELOW ? 0 : gain;
}

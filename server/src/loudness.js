// Audio loudness: measured once per video (EBU R128 integrated loudness, via ffmpeg), turned into
// a playback gain against one fixed target, so every video lands at the same natural level
// whatever else is in the library.
import { spawn } from 'node:child_process';

// Bump to have every video measured again (2: the first version could fail silently).
export const LOUDNESS_VERSION = 2;
// YouTube's own reference level, so videos sound as they do in the YouTube app.
export const DEFAULT_TARGET = -14;
const MAX_CUT = -20;
const MAX_BOOST = 12;
const TRUE_PEAK_CEILING = -1; // dBTP kept free when boosting
const IGNORE_BELOW = 0.3; // dB; smaller corrections are not worth touching the audio path

/** Pull the summary numbers out of ffmpeg's ebur128 report. Null when the report is missing. */
export function parseEbur128(stderr) {
  const at = stderr.lastIndexOf('Summary:');
  if (at < 0) return null;
  const summary = stderr.slice(at);
  const pick = (re) => {
    const m = summary.match(re);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) ? n : null; // "-inf" (silence) is not finite
  };
  return {
    integrated: pick(/Integrated loudness:[\s\S]*?\bI:\s*(-?[\d.]+|-?inf)\s*LUFS/),
    range: pick(/Loudness range:[\s\S]*?\bLRA:\s*(-?[\d.]+|-?inf)\s*LU\b/),
    peak: pick(/True peak:[\s\S]*?\bPeak:\s*(-?[\d.]+|-?inf)\s*dBFS/),
  };
}

/**
 * Never throws. A failure is stored as "no loudness" plus the reason (so it can be diagnosed and is
 * not retried until LOUDNESS_VERSION changes) and logged.
 */
export function measureLoudness(config, file, { onChild } = {}) {
  return new Promise((resolve) => {
    const fail = (reason, tail = '') => {
      const lines = tail.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
      console.warn(`loudness not measured for ${file}: ${reason}${lines ? ` (${lines.slice(0, 300)})` : ''}`);
      resolve({ v: LOUDNESS_VERSION, integrated: null, peak: null, range: null, error: reason });
    };
    let child;
    try {
      child = spawn(config.ffmpeg, [
        '-hide_banner', '-nostats', '-nostdin', '-i', file,
        '-map', '0:a:0', '-vn', '-sn', '-dn', // the first audio track only
        '-af', 'ebur128=peak=true', '-f', 'null', '-',
      ], { detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (e) { return fail(`could not start ffmpeg: ${e.message}`); }
    onChild?.(child);
    let err = '';
    child.stderr.on('data', (d) => { err = (err + d).slice(-16000); });
    child.on('error', (e) => fail(`could not run ffmpeg: ${e.message}`));
    child.on('close', (code, signal) => {
      if (code !== 0) return fail(`ffmpeg exited with ${code ?? signal}`, err);
      const parsed = parseEbur128(err);
      if (!parsed) return fail('no loudness report in ffmpeg output', err);
      resolve({ v: LOUDNESS_VERSION, ...parsed });
    });
  });
}

/** Integrated loudness in LUFS from the stored JSON, or null when not measured. */
export function measuredLoudness(loudness) {
  try {
    const l = loudness && JSON.parse(loudness);
    return l && Number.isFinite(l.integrated) ? l.integrated : null;
  } catch { return null; }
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

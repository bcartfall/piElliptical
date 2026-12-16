// Small helpers over node:http: JSON, auth and ranged file streaming.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.ico': 'image/x-icon',
};

export function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'cache-control': 'no-store',
  });
  res.end(data);
}

export async function readJson(req, limit = 1_000_000) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw Object.assign(new Error('Expected application/json'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || '{}') ?? {};
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

export function authorised(req, password) {
  if (!password) return true;
  const [scheme, value] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Basic' || !value) return false;
  const decoded = Buffer.from(value, 'base64').toString();
  const given = decoded.slice(decoded.indexOf(':') + 1);
  const hash = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(hash(given), hash(password));
}

/** Block other websites from driving the API through the user's browser. */
export function sameOrigin(req) {
  if (['GET', 'HEAD'].includes(req.method) || !req.headers.origin) return true;
  try {
    return new URL(req.headers.origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/** Returns {start, end}, null for "send everything", or false if unsatisfiable. */
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? false : { start, end };
}

export async function sendFile(req, res, file, cache = 'no-cache') {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return sendJson(res, 404, { error: 'Not found' });
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
    'accept-ranges': 'bytes', 'cache-control': cache, etag,
  };
  if (req.headers['if-none-match'] === etag) return res.writeHead(304, headers).end();
  const range = parseRange(req.headers.range, stat.size);
  if (range === false) return res.writeHead(416, { 'content-range': `bytes */${stat.size}` }).end();
  const { start, end } = range ?? { start: 0, end: stat.size - 1 };
  headers['content-length'] = stat.size ? end - start + 1 : 0;
  if (range) headers['content-range'] = `bytes ${start}-${end}/${stat.size}`;
  res.writeHead(range ? 206 : 200, headers);
  if (req.method === 'HEAD' || !stat.size) return res.end();
  pipeline(fs.createReadStream(file, { start, end }), res, () => {}); // aborted seeks are normal
}

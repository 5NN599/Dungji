import { SESSION_DAYS } from './config.js';

const enc = new TextEncoder();

// ---------- 바이트/문자열 변환 ----------
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (buf) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// ---------- 비밀번호 (PBKDF2-SHA256) ----------
// Cloudflare Workers 의 PBKDF2 반복 횟수 상한은 100,000 입니다.
// 저장된 해시에 반복 횟수가 같이 들어 있어서, 나중에 숫자를 바꿔도 예전 비밀번호가 계속 통해요.
export const MAX_ITERATIONS = 100000;

export function iterationsFrom(env) {
  const n = Number(env && env.PBKDF2_ITERATIONS);
  return Number.isFinite(n) && n >= 10000 ? Math.min(MAX_ITERATIONS, Math.floor(n)) : MAX_ITERATIONS;
}

async function derive(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  return crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    256,
  );
}

export async function hashPassword(password, iterations = MAX_ITERATIONS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await derive(password, salt, iterations);
  return `pbkdf2$${iterations}$${toB64(salt)}$${toB64(bits)}`;
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function verifyPassword(password, stored) {
  const [scheme, iter, saltB64, hashB64] = String(stored).split('$');
  if (scheme !== 'pbkdf2') return false;
  const n = Number(iter);
  if (!Number.isInteger(n) || n < 1 || n > MAX_ITERATIONS) return false;
  const bits = await derive(password, fromB64(saltB64), n);
  return safeEqual(new Uint8Array(bits), fromB64(hashB64));
}

// 존재하지 않는 아이디로 로그인 시도해도 같은 시간이 걸리게 하려는 더미 해시
let dummy;
export async function dummyHash(iterations) {
  dummy ??= await hashPassword('dummy-password-for-timing', iterations);
  return dummy;
}

// ---------- 로그인 토큰(세션) ----------
// 브라우저에는 무작위 토큰만 주고, DB 에는 그 토큰의 SHA-256 값만 저장합니다.
async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

export const now = () => Math.floor(Date.now() / 1000);

const TOKEN_RE = /^[0-9a-f]{64}$/;

export async function createSession(db, userId) {
  const token = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const expires = now() + SESSION_DAYS * 86400;
  await db
    .prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sha256Hex(token), userId, expires)
    .run();
  return { token, expires };
}

export async function findSessionUser(db, token) {
  if (!token || !TOKEN_RE.test(token)) return null;
  return db
    .prepare(
      `SELECT u.id, u.username, u.nickname, u.role, u.status
         FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
    )
    .bind(await sha256Hex(token), now())
    .first();
}

export async function destroySession(db, token) {
  if (!token || !TOKEN_RE.test(token)) return;
  await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
}

// "Authorization: Bearer <토큰>" 에서 토큰만 꺼내기
export function bearerToken(request) {
  const m = (request.headers.get("Authorization") || "").match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

// ---------- 도배 방지 ----------
// 허용 횟수를 넘으면 false 를 돌려줍니다.
export async function allow(db, name, id, [limit, windowSec]) {
  const t = now();
  const bucket = Math.floor(t / windowSec);
  const key = `${name}:${id}:${bucket}`;
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, expires_at) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(key, (bucket + 1) * windowSec + 60)
    .first();
  // 가끔 오래된 기록 정리
  if (Math.random() < 0.05) {
    await db.prepare('DELETE FROM rate_limits WHERE expires_at < ?').bind(t).run();
  }
  return row.count <= limit;
}

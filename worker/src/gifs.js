// GIF 검색 (Klipy). Tenor API 는 2026-06-30 에 종료돼서 Klipy 를 써요.
// API 키가 주소 안에 들어가기 때문에 브라우저가 직접 부르지 않고 Worker 가 대신 불러요.

import { GIF_HOSTS } from './config.js';

// 글에 넣을 수 있는 GIF 주소인지: https + 허용된 도메인 + 안전한 글자만
const SAFE_URL = /^https:\/\/([a-z0-9.-]+)\/[A-Za-z0-9._~:/?#%=+@!$*,;-]*$/i;
export function isGifUrl(u) {
  if (typeof u !== 'string' || u.length > 500) return false;
  const m = u.match(SAFE_URL);
  if (!m) return false;
  const host = m[1].toLowerCase();
  return GIF_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

const SIZE_RANK = { xs: 0, tiny: 0, sm: 1, small: 1, md: 2, medium: 2, hd: 3, lg: 3, large: 3, original: 4 };

// 응답 모양이 {files:{md:{gif:{url}}}} 이든 {files:{gif:{url}}} 이든 gif 주소를 찾아내요
function collectGifFiles(node, path, out) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.url === 'string') {
    if (path.some((k) => String(k).toLowerCase() === 'gif')) {
      const size = path.map((k) => String(k).toLowerCase()).find((k) => k in SIZE_RANK);
      out.push({ url: node.url, rank: size === undefined ? 2 : SIZE_RANK[size], w: Number(node.width) || 0, h: Number(node.height) || 0 });
    }
    return;
  }
  for (const [k, v] of Object.entries(node)) collectGifFiles(v, [...path, k], out);
}

export function normalizeItem(item) {
  if (!item || typeof item !== 'object') return null;
  const files = [];
  collectGifFiles(item.files || item.file, [], files);
  const ok = files.filter((f) => isGifUrl(f.url));
  if (!ok.length) return null;
  ok.sort((a, b) => a.rank - b.rank);
  const preview = ok[0];
  const full = ok.reduce((best, f) => (Math.abs(f.rank - 2) < Math.abs(best.rank - 2) ? f : best), ok[0]);
  return {
    id: String(item.id ?? item.slug ?? full.url).slice(0, 80),
    title: String(item.title || '').slice(0, 80),
    preview: preview.url,
    url: full.url,
    w: full.w,
    h: full.h,
  };
}

export async function searchGifs(env, { q, page, userId }) {
  const key = String(env.KLIPY_API_KEY || '');
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(key)) return { status: 503, error: 'GIF 검색이 아직 설정되지 않았어요.' };
  const params = new URLSearchParams({ page: String(page), per_page: '24', customer_id: `u${userId}`, locale: 'kr_KR' });
  if (q) params.set('q', q);
  const endpoint = q ? 'search' : 'trending';
  let res;
  try {
    res = await fetch(`https://api.klipy.com/api/v1/${key}/gifs/${endpoint}?${params}`, { headers: { Accept: 'application/json' } });
  } catch {
    return { status: 502, error: 'GIF 서버에 연결하지 못했어요.' };
  }
  if (!res.ok) return { status: 502, error: 'GIF를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.' };
  const json = await res.json().catch(() => null);
  const list = json && json.data && Array.isArray(json.data.data) ? json.data.data : [];
  return {
    status: 200,
    gifs: list.map(normalizeItem).filter(Boolean),
    hasNext: Boolean(json && json.data && json.data.has_next),
    page,
  };
}

// 댓글용: 본문에서 !gif(주소) 줄을 떼어내요. 허용된 주소만 GIF 로 인정하고, 나머지는 글자로 남겨요.
const GIF_LINE = /^!gif\((\S+)\)\s*$/;
export function splitGif(content) {
  const keep = [];
  const gifs = [];
  for (const line of String(content).split('\n')) {
    const m = line.match(GIF_LINE);
    if (m && isGifUrl(m[1])) gifs.push(m[1]);
    else keep.push(line);
  }
  return { text: keep.join('\n').trim(), gifs };
}

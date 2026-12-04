import { LIMITS } from './config.js';

const TAG_RE = /^[\p{L}\p{N}_ -]+$/u;

export function isValidTag(name) {
  return typeof name === 'string' && name.length > 0 && [...name].length <= LIMITS.tagMax && TAG_RE.test(name);
}

// "여행, #맛집, 여행" → { tags: ['여행', '맛집'] }  (중복 제거, 앞의 # 제거)
export function parseTags(input) {
  const seen = new Set();
  const tags = [];
  for (const piece of String(input).split(/[,，]/)) {
    const t = piece.trim().replace(/^#+/, '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (!isValidTag(t)) {
      return { error: `태그는 글자·숫자·밑줄·하이픈만 쓸 수 있고, ${LIMITS.tagMax}자까지예요.` };
    }
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(t);
  }
  if (tags.length > LIMITS.tagsPerPost) return { error: `태그는 최대 ${LIMITS.tagsPerPost}개까지 달 수 있어요.` };
  return { tags };
}

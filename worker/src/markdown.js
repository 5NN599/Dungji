// 작고 안전한 마크다운 변환기.
// 먼저 모든 HTML 을 이스케이프한 뒤에 마크다운 문법만 태그로 바꾸므로,
// 글에 <script> 같은 것이 들어 있어도 그대로 글자로만 보입니다.
// 지원: 제목(#~###), 굵게, 기울임, 인라인 코드, 코드 블록, 링크(http/https/mailto),
//       인용, 목록(-, 1.), 구분선, 줄바꿈. 이미지는 지원하지 않고, 한 줄에 !gif(주소) 만 허용된 GIF 도메인일 때 그림으로 바꿔요.

import { isGifUrl } from './gifs.js';

// HTML 특수문자를 글자로 바꾸기 (모든 출력의 첫 단계)
export function esc(v) {
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inline(text) {
  const stash = [];
  const hold = (htmlPiece) => {
    stash.push(htmlPiece);
    return `\u0000${stash.length - 1}\u0000`;
  };
  // 입력에 섞인 제어문자는 임시 표시와 헷갈리지 않도록 제거
  let s = esc(String(text).replace(/\u0000/g, ''));
  // 1) 인라인 코드를 먼저 빼 두기
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  // 2) 링크 (주소는 이미 이스케이프됨 → 따옴표로 속성을 깨고 나갈 수 없음)
  s = s.replace(
    /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g,
    (_, label, href) =>
      hold(`<a href="${href}" target="_blank" rel="nofollow noopener ugc">${label}</a>`),
  );
  // 3) 굵게 / 기울임
  s = s.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  // 4) 빼 둔 것 되돌리기 (링크 이름 안의 코드 표시까지 두 번 반복)
  for (let n = 0; n < 2; n++) s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
  return s;
}

const GIF_LINE = /^!gif\((\S+)\)\s*$/;

export function renderMarkdown(src) {
  const lines = String(src).replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;

  const isBlockStart = (l) =>
    /^(#{1,3})\s/.test(l) || /^```/.test(l) || /^>\s?/.test(l) || /^\s*([-*]|\d+\.)\s+/.test(l) || /^(-{3,}|\*{3,})\s*$/.test(l) || GIF_LINE.test(l);

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    // 코드 블록
    if (/^```/.test(line)) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++; // 닫는 ```
      out.push(`<pre><code>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // GIF (허용된 도메인의 https 주소만)
    const gif = line.match(GIF_LINE);
    if (gif && isGifUrl(gif[1])) {
      out.push(`<p class="gif-wrap"><img class="gif" src="${esc(gif[1])}" alt="GIF" loading="lazy" referrerpolicy="no-referrer"></p>`);
      i++;
      continue;
    }

    // 제목
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) {
      // 글 제목이 h1 이므로 본문의 # 은 h2 부터 시작
      const level = h[1].length + 1;
      out.push(`<h${level}>${inline(h[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    // 구분선
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // 인용
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
      out.push(`<blockquote>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</blockquote>`);
      continue;
    }

    // 목록
    const li = line.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
    if (li) {
      const ordered = /\d+\./.test(li[1]);
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*([-*]|\d+\.)\s+(.*)$/);
        if (!m || /\d+\./.test(m[1]) !== ordered) break;
        items.push(`<li>${inline(m[2])}</li>`);
        i++;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    // 문단
    const buf = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) buf.push(lines[i++]);
    if (!buf.length) buf.push(lines[i++]); // 무한루프 방지
    out.push(`<p>${inline(buf.join('\n')).replace(/\n/g, '<br>')}</p>`);
  }

  return out.join('\n');
}

// 목록에 보여줄 짧은 미리보기 (마크다운 기호 제거)
export function makeExcerpt(src, max = 120) {
  const text = String(src)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^!gif\(\S*\)\s*$/gm, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^(#{1,3}|>|[-*]|\d+\.)\s+/gm, '')
    .replace(/[*_]{1,2}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, max).trimEnd() + '…' : text;
}

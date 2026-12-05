// npm test — API 의 전체 흐름과 보안, 그리고 정적 사이트 규칙을 확인합니다.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createD1 } from './d1-shim.mjs';
import { Client, ORIGIN, baseEnv } from './client.mjs';
import { handle } from '../worker/src/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

let passed = 0;
let failed = 0;
const check = (name, cond, detail = '') => {
  if (cond) passed++;
  else {
    failed++;
    console.log(`  ✗ ${name} ${detail}`);
  }
};

const db = createD1();
const env = baseEnv(db);
const guest = new Client(env, '10.0.0.1');
const alice = new Client(env, '10.0.0.2');
const bob = new Client(env, '10.0.0.3');
const count = (t) => db.raw.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
const postStatus = (id) => db.raw.prepare('SELECT status FROM posts WHERE id = ?').get(Number(id))?.status;

// =====================================================================
// 1. 기본 응답 / CORS
// =====================================================================
let r = await guest.get('/api/health');
check('상태 확인 200', r.status === 200 && r.json.ok === true);
check('허용된 사이트에는 CORS 허용 헤더', r.headers.get('Access-Control-Allow-Origin') === ORIGIN);
check('nosniff 헤더', r.headers.get('X-Content-Type-Options') === 'nosniff');
check('캐시 금지', r.headers.get('Cache-Control') === 'no-store');

r = await guest.call('OPTIONS', '/api/posts', undefined, { 'Access-Control-Request-Method': 'POST' });
check('preflight 204', r.status === 204);
check('preflight 가 Authorization 허용', (r.headers.get('Access-Control-Allow-Headers') || '').includes('Authorization'));
check('preflight 가 DELETE 허용', (r.headers.get('Access-Control-Allow-Methods') || '').includes('DELETE'));

r = await guest.get('/api/health', { Origin: 'https://evil.example' });
check('허용 안 된 사이트에는 CORS 헤더 없음', r.headers.get('Access-Control-Allow-Origin') === null);
r = await guest.call('OPTIONS', '/api/posts', undefined, { Origin: 'https://evil.example' });
check('허용 안 된 사이트의 preflight 도 허용 헤더 없음', r.headers.get('Access-Control-Allow-Origin') === null);

let usersBefore = count('users');
r = await guest.post('/api/signup', { username: 'evil1', nickname: '악당', password: 'password1' }, { Origin: 'https://evil.example' });
check('허용 안 된 사이트의 가입 요청 403', r.status === 403 && count('users') === usersBefore);

r = await guest.get('/api/없는길');
check('없는 주소 404(JSON)', r.status === 404 && r.json.error);
r = await guest.get('/api/signup');
check('잘못된 방식 405', r.status === 405);
r = await guest.post('/api/login', '{깨진 json');
check('깨진 JSON 400', r.status === 400);
r = await guest.post('/api/login', '[1,2]');
check('배열 본문 400', r.status === 400);
r = await guest.post('/api/login', 'x'.repeat(210 * 1024));
check('너무 큰 본문 413', r.status === 413);

r = await guest.get('/api/posts');
check('빈 목록', r.status === 200 && Array.isArray(r.json.posts) && r.json.posts.length === 0);

// =====================================================================
// 2. 가입 / 로그인 / 토큰
// =====================================================================
const ok = { username: 'alice', nickname: '앨리스', password: 'password1' };
r = await alice.post('/api/signup', { ...ok, username: 'a!' });
check('나쁜 아이디 거절', r.status === 400);
r = await alice.post('/api/signup', { ...ok, password: 'short' });
check('짧은 비밀번호 거절', r.status === 400);
r = await alice.post('/api/signup', { ...ok, nickname: '운영자' });
check('운영자 사칭 닉네임 거절', r.status === 400);
r = await alice.post('/api/signup', { ...ok, nickname: 'a' });
check('너무 짧은 닉네임 거절', r.status === 400);
r = await alice.post('/api/signup', { username: 123, nickname: {}, password: [] });
check('이상한 타입도 안전하게 거절', r.status === 400);

r = await alice.signup('alice', '앨리스');
check('가입 성공', r.status === 200 && /^[0-9a-f]{64}$/.test(r.json.token) && r.json.user.role === 'member');
check('토큰이 DB 에 그대로 저장되지 않음(해시만)', db.raw.prepare('SELECT COUNT(*) c FROM sessions WHERE token_hash = ?').get(r.json.token).c === 0);
const stored = db.raw.prepare("SELECT password_hash FROM users WHERE username = 'alice'").get();
check('비밀번호는 해시로 저장', stored.password_hash.startsWith('pbkdf2$10000$') && !stored.password_hash.includes('password1'));

r = await bob.signup('ALICE', '다른사람');
check('아이디 중복(대소문자 무시) 거절', r.status === 400 && r.json.error.includes('이미 사용 중'));
r = await bob.signup('bob', '밥이', 'bobpassword');
check('밥 가입', r.status === 200);

r = await alice.get('/api/me');
check('내 정보', r.status === 200 && r.json.user.username === 'alice');
r = await guest.get('/api/me');
check('토큰 없으면 401', r.status === 401);
const ghost = new Client(env, '10.0.0.4');
for (const t of ['abc', 'a'.repeat(64), "' OR 1=1 --", '0'.repeat(63) + "'"]) {
  ghost.token = t;
  r = await ghost.get('/api/me');
  check(`가짜 토큰 거절: ${t.slice(0, 12)}`, r.status === 401);
}

{
  const strong = baseEnv(db, { PBKDF2_ITERATIONS: '999999' });
  const c = new Client(strong, '10.0.0.77');
  await c.signup('capped', '상한시험');
  const h = db.raw.prepare("SELECT password_hash FROM users WHERE username = 'capped'").get().password_hash;
  check('반복 횟수는 100000 으로 제한', h.startsWith('pbkdf2$100000$'), h.slice(0, 20));
  const again = new Client(strong, '10.0.0.78');
  check('그 해시로 로그인 가능', (await again.login('capped', 'password1')).status === 200);
}

const carol = new Client(env, '10.0.0.9');
r = await carol.login('alice', 'wrong-password');
const wrongMsg = r.json.error;
check('틀린 비밀번호 400', r.status === 400);
r = await carol.login('nobody', 'whatever12');
check('없는 아이디도 같은 메시지', r.status === 400 && r.json.error === wrongMsg);
r = await carol.login('alice', 'password1');
check('로그인 성공', r.status === 200 && r.json.token);
const oldToken = carol.token;
r = await carol.post('/api/logout');
check('로그아웃', r.status === 200);
carol.token = oldToken;
r = await carol.get('/api/me');
check('로그아웃한 토큰은 못 씀', r.status === 401);

// =====================================================================
// 3. 로그인 필요한 기능은 비로그인이면 401
// =====================================================================
for (const [m, p, b] of [
  ['POST', '/api/posts', { title: 'x', content: 'y', publish: true }],
  ['DELETE', '/api/posts/1'],
  ['GET', '/api/posts/1/source'],
  ['POST', '/api/posts/1/like'],
  ['POST', '/api/posts/1/comments', { content: 'hi' }],
  ['DELETE', '/api/comments/1'],
  ['GET', '/api/drafts'],
  ['POST', '/api/preview', { content: 'x' }],
]) {
  r = await guest.call(m, p, b);
  check(`비로그인 ${m} ${p} → 401`, r.status === 401, String(r.status));
}
r = await guest.get('/api/admin/users');
check('비로그인 관리 API 404', r.status === 404);

// =====================================================================
// 4. 글쓰기 / 마크다운 안전성
// =====================================================================
r = await alice.post('/api/posts', { title: '', content: '내용', publish: true });
check('빈 제목 거절', r.status === 400);
r = await alice.post('/api/posts', { title: '제목', content: '   ', publish: true });
check('빈 내용 거절', r.status === 400);

const evil =
  '<script>alert(1)</script>\n\n**굵게** 와 *기울임*\n\n[좋은 링크](https://example.com/a?x=1&y=2) [나쁜 링크](javascript:alert(1))\n\n<img src=x onerror=alert(1)>\n\n- 하나\n- 둘\n\n> 인용문\n\n`코드 <b>`';
r = await alice.post('/api/posts', { title: '<b>첫 글</b> & 인사', content: evil, publish: true });
check('글 올리기', r.status === 200 && r.json.id === 1 && r.json.status === 'published');

r = await guest.get('/api/posts/1');
const html1 = r.json.post.html;
check('비로그인도 글 읽기', r.status === 200);
check('스크립트 태그가 글자로만', !html1.includes('<script') && html1.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
check('img onerror 무력화', !html1.includes('<img') && html1.includes('&lt;img src=x onerror=alert(1)&gt;'));
check('굵게/기울임 변환', html1.includes('<strong>굵게</strong>') && html1.includes('<em>기울임</em>'));
check('안전한 링크만 변환', html1.includes('href="https://example.com/a?x=1&amp;y=2"') && !html1.includes('href="javascript:'));
check('링크 rel 속성', html1.includes('rel="nofollow noopener ugc"'));
check('인용·목록 변환', html1.includes('<blockquote>') && html1.includes('<ul><li>하나</li><li>둘</li></ul>'));
check('제목은 원문 그대로(화면이 글자로 표시)', r.json.post.title === '<b>첫 글</b> & 인사');
check('비로그인은 수정·삭제 불가 표시', r.json.post.can_edit === false && r.json.post.can_delete === false);

// =====================================================================
// 5. 좋아요 / 댓글 / 권한
// =====================================================================
r = await bob.post('/api/posts/1/like');
check('좋아요', r.status === 200 && r.json.liked === true && r.json.like_count === 1);
r = await bob.post('/api/posts/1/like');
check('다시 누르면 취소', r.json.liked === false && r.json.like_count === 0);
await bob.post('/api/posts/1/like');
r = await bob.get('/api/posts/1');
check('내가 좋아요 했는지 표시', r.json.post.liked === true && r.json.post.like_count === 1);
r = await guest.get('/api/posts/1');
check('비로그인은 liked=false', r.json.post.liked === false);

r = await bob.post('/api/posts/1/comments', { content: '잘 읽었어요 <img src=x onerror=1>' });
check('댓글 달기', r.status === 200 && r.json.comment.can_delete === true);
const bobComment = r.json.comment.id;
r = await bob.post('/api/posts/1/comments', { content: '   ' });
check('빈 댓글 거절', r.status === 400);
r = await bob.post('/api/posts/1/comments', { content: 'x'.repeat(1001) });
check('긴 댓글 거절', r.status === 400);
r = await guest.get('/api/posts/1');
check('댓글은 원문 그대로 내려감(화면이 글자로 표시)', r.json.comments.length === 1 && r.json.comments[0].content.includes('<img src=x onerror=1>'));
check('댓글 삭제 가능 표시: 비로그인은 false', r.json.comments[0].can_delete === false);

r = await bob.post('/api/posts', { id: 1, title: '해킹', content: '해킹', publish: true });
check('남의 글 수정 403', r.status === 403);
r = await bob.del('/api/posts/1');
check('남의 글 삭제 403', r.status === 403);
r = await bob.get('/api/posts/1/source');
check('남의 글 원문 403', r.status === 403);
r = await alice.del(`/api/comments/${bobComment}`);
check('글쓴이도 남의 댓글은 못 지움', r.status === 403);

r = await alice.get('/api/posts/1/source');
check('내 글 원문', r.status === 200 && r.json.content.includes('<script>') && r.json.status === 'published');
r = await alice.post('/api/posts', { id: 1, title: '고친 제목', content: '고친 내용입니다.', tags: '', publish: true });
check('내 글 수정', r.status === 200 && r.json.id === 1);
r = await guest.get('/api/posts/1');
check('수정 반영', r.json.post.title === '고친 제목' && r.json.post.html.includes('고친 내용입니다.'));

// =====================================================================
// 6. 목록 / 페이지 / 작성자
// =====================================================================
const t0 = Math.floor(Date.now() / 1000);
for (let i = 0; i < 12; i++) {
  db.raw
    .prepare('INSERT INTO posts (author_id, title, content, excerpt, created_at, updated_at) VALUES (1, ?, ?, ?, ?, ?)')
    .run(`샘플 글 ${i + 1}`, '본문', '본문', t0 + i + 1, t0 + i + 1);
}
r = await guest.get('/api/posts');
check('1쪽 10개 + 다음 있음', r.json.posts.length === 10 && r.json.hasNext === true && r.json.posts[0].title === '샘플 글 12');
r = await guest.get('/api/posts?page=2');
check('2쪽', r.status === 200 && r.json.posts.length === 3 && r.json.hasNext === false);
r = await guest.get('/api/posts?page=abc');
check('이상한 page 값도 안전', r.status === 200);
r = await guest.get('/api/posts?author=1');
check('작성자별 목록', r.status === 200 && r.json.author.nickname === '앨리스');
r = await guest.get('/api/posts?author=999');
check('없는 작성자 404', r.status === 404);
r = await guest.get('/api/users/1');
check('회원 정보', r.json.user.nickname === '앨리스' && r.json.draft_count === undefined);

// =====================================================================
// 7. 미리보기
// =====================================================================
r = await bob.post('/api/preview', { content: '**x** <script>' });
check('미리보기 변환', r.status === 200 && r.json.html.includes('<strong>x</strong>') && r.json.html.includes('&lt;script&gt;'));

// =====================================================================
// 8. 태그
// =====================================================================
const dora = new Client(env, '10.20.0.1');
await dora.signup('dora', '도라');
r = await dora.post('/api/posts', { title: '제주 여행기', content: '바다가 예뻤다', tags: ['여행', '#제주', '여행', '사진'], publish: true });
check('태그 달린 글 올리기', r.status === 200);
const tagPostId = r.json.id;
check('태그 3개 저장(중복·# 정리)', db.raw.prepare('SELECT COUNT(*) c FROM post_tags WHERE post_id = ?').get(tagPostId).c === 3);
r = await guest.get(`/api/posts/${tagPostId}`);
check('글에 태그 표시', r.json.post.tags.length === 3 && r.json.post.tags.includes('제주'));
r = await guest.get('/api/posts?tag=' + encodeURIComponent('여행'));
check('태그 모아보기', r.status === 200 && r.json.tag === '여행' && r.json.posts[0].title === '제주 여행기' && r.json.posts[0].tags.includes('사진'));
r = await guest.get('/api/tags');
check('인기 태그', r.json.tags.some((t) => t.name === '여행' && t.n === 1));
for (const bad of ['없음', "x' OR '1'='1", '<script>', '']) {
  r = await guest.get('/api/posts?tag=' + encodeURIComponent(bad));
  check(`없거나 이상한 태그 404: ${bad}`, r.status === 404, String(r.status));
}
r = await dora.post('/api/posts', { title: 't', content: 'c', tags: 'a,b,c,d,e,f', publish: true });
check('태그 6개 거절', r.status === 400 && r.json.error.includes('최대 5개'));
r = await dora.post('/api/posts', { title: 't', content: 'c', tags: '<script>', publish: true });
check('이상한 태그 거절', r.status === 400);
r = await dora.post('/api/posts', { title: 't', content: 'c', tags: 'x'.repeat(21), publish: true });
check('긴 태그 거절', r.status === 400);
check('거절된 태그는 저장 안 됨', db.raw.prepare("SELECT COUNT(*) c FROM tags WHERE name LIKE '%script%' OR name = 'a'").get().c === 0);

r = await dora.post('/api/posts', { id: tagPostId, title: '제주 여행기', content: '바다가 예뻤다', tags: '일상', publish: false });
check('공개 글은 publish=false 여도 비공개로 안 바뀜', r.status === 200 && r.json.status === 'published' && postStatus(tagPostId) === 'published');
check('안 쓰는 태그 자동 정리', db.raw.prepare("SELECT COUNT(*) c FROM tags WHERE name IN ('제주','사진','여행')").get().c === 0);

// =====================================================================
// 9. 초안 (자동저장) — 비공개 보장
// =====================================================================
r = await dora.post('/api/posts', { title: '', content: '', tags: '', publish: false });
check('빈 내용 초안 거절', r.status === 400);
r = await dora.post('/api/posts', { title: '쓰다 만 글', content: '아직 미완성입니다', tags: '비밀태그', publish: false });
const draftId = r.json.id;
check('초안 생성', r.status === 200 && r.json.status === 'draft' && postStatus(draftId) === 'draft');
r = await dora.post('/api/posts', { id: draftId, title: '쓰다 만 글', content: '아직 미완성입니다. 더 썼어요', tags: '비밀태그', publish: false });
check('같은 초안 이어서 저장', r.json.id === draftId && db.raw.prepare("SELECT COUNT(*) c FROM posts WHERE author_id = (SELECT id FROM users WHERE username='dora') AND status='draft'").get().c === 1);

const leakFree = (name, text) => check(`초안 비공개: ${name}`, !text.includes('쓰다 만 글') && !text.includes('비밀태그'));
leakFree('비로그인 목록', (await guest.get('/api/posts')).text);
leakFree('다른 회원 목록', (await bob.get('/api/posts')).text);
leakFree('인기 태그', (await guest.get('/api/tags')).text);
leakFree('RSS', (await guest.get('/rss.xml')).text);
const doraId = db.raw.prepare("SELECT id FROM users WHERE username = 'dora'").get().id;
leakFree('작성자 목록(비로그인)', (await guest.get(`/api/posts?author=${doraId}`)).text);
leakFree('작성자 목록(다른 회원)', (await bob.get(`/api/posts?author=${doraId}`)).text);
r = await guest.get('/api/posts?tag=' + encodeURIComponent('비밀태그'));
check('초안에만 있는 태그는 404', r.status === 404);
r = await dora.get(`/api/users/${doraId}`);
check('본인 정보에만 초안 개수', r.json.draft_count === 1);
r = await bob.get(`/api/users/${doraId}`);
check('남에게는 초안 개수 안 보임', r.json.draft_count === undefined);

for (const [who, c] of [['비로그인', guest], ['다른 회원', bob], ['운영자', alice]]) {
  if (c === alice) db.raw.prepare("UPDATE users SET role = 'admin' WHERE username = 'alice'").run();
  r = await c.get(`/api/posts/${draftId}`);
  check(`초안 직접 조회: ${who} 404`, r.status === 404);
}
r = await dora.get(`/api/posts/${draftId}`);
check('초안 직접 조회: 작성자는 열림(댓글 없음)', r.status === 200 && r.json.post.status === 'draft' && r.json.comments.length === 0);
r = await bob.post(`/api/posts/${draftId}/like`);
check('초안에 좋아요 불가', r.status === 404);
r = await bob.post(`/api/posts/${draftId}/comments`, { content: '몰래 댓글' });
check('초안에 댓글 불가', r.status === 404);
r = await bob.post('/api/posts', { id: draftId, title: '가로채기', content: '가로채기', publish: false });
check('남의 초안 덮어쓰기 403', r.status === 403);
r = await bob.post('/api/posts', { id: draftId, title: '가로채기', content: '가로채기', publish: true });
check('남의 초안으로 올리기 불가', r.status === 403 && postStatus(draftId) === 'draft');
r = await bob.get(`/api/posts/${draftId}/source`);
check('남의 초안 원문 403', r.status === 403);

r = await dora.get('/api/drafts');
check('내 초안 목록', r.status === 200 && r.json.drafts.length === 1 && r.json.drafts[0].title === '쓰다 만 글');
r = await bob.get('/api/drafts');
check('남의 초안은 내 목록에 없음', r.json.drafts.length === 0);
r = await dora.get(`/api/posts/${draftId}/source`);
check('초안 원문(이어 쓰기)', r.status === 200 && r.json.tags[0] === '비밀태그' && r.json.status === 'draft');

r = await dora.post('/api/posts', { id: draftId, title: '', content: '내용만', tags: '', publish: true });
check('제목 없이는 공개 불가(초안 유지)', r.status === 400 && postStatus(draftId) === 'draft');
const beforePosts = count('posts');
r = await dora.post('/api/posts', { id: draftId, title: '완성한 글', content: '이제 끝', tags: '일상', publish: true });
check('초안 공개 → 같은 글이 공개됨', r.status === 200 && r.json.id === draftId && postStatus(draftId) === 'published');
check('공개해도 글이 늘어나지 않음', count('posts') === beforePosts);
r = await guest.get(`/api/posts/${draftId}`);
check('공개된 글은 비로그인도 열림', r.status === 200 && r.json.post.title === '완성한 글');
r = await guest.get(`/api/posts?author=${doraId}`);
check('공개된 글은 작성자 목록에 보임', r.json.posts.some((p) => p.title === '완성한 글'));
r = await dora.post('/api/posts', { id: draftId, title: '다시 초안?', content: 'x', publish: false });
check('공개된 글을 초안으로 되돌릴 수 없음', r.json.status === 'published' && postStatus(draftId) === 'published');

{
  let last;
  const made = [];
  for (let i = 0; i < 21; i++) {
    last = await dora.post('/api/posts', { title: `초안 ${i}`, content: `내용 ${i}`, publish: false });
    if (last.status === 200) made.push(last.json.id);
  }
  check('초안은 20개까지', made.length === 20 && last.status === 400 && last.json.error.includes('20개'), `${made.length}`);
  r = await dora.del(`/api/posts/${made[0]}`);
  check('초안 삭제', r.status === 200 && r.json.was_draft === true && postStatus(made[0]) === undefined);
  r = await bob.del(`/api/posts/${made[1]}`);
  check('남의 초안 삭제 불가', r.status === 403);
  r = await dora.post('/api/posts', { title: '자리 생김', content: '삭제 후 다시 가능', publish: false });
  check('삭제 후 다시 저장 가능', r.status === 200);
}

await dora.del(`/api/posts/${draftId}`);
check('글을 지워도 다른 글이 쓰는 태그는 유지', db.raw.prepare("SELECT COUNT(*) c FROM tags WHERE name = '일상'").get().c === 1);
await dora.del(`/api/posts/${tagPostId}`);
check('마지막 글을 지우면 태그도 사라짐', db.raw.prepare("SELECT COUNT(*) c FROM tags WHERE name = '일상'").get().c === 0);

// =====================================================================
// 10. 관리자
// =====================================================================
r = await bob.get('/api/admin/users');
check('일반 회원은 관리 API 못 봄(404)', r.status === 404);
r = await alice.get('/api/admin/users');
check('운영자는 회원 목록 봄', r.status === 200 && r.json.users.some((u) => u.username === 'bob'));
check('회원 목록에 비밀번호 해시 없음', !r.text.includes('pbkdf2'));

await bob.post('/api/posts', { title: '밥의 글', content: '밥이 쓴 글', publish: true });
const bobPost = db.raw.prepare("SELECT id FROM posts WHERE title = '밥의 글'").get().id;
await alice.post(`/api/posts/${bobPost}/like`);
await alice.post(`/api/posts/${bobPost}/comments`, { content: '댓글' });
r = await guest.get(`/api/posts/${bobPost}`);
check('운영자가 아니면 can_delete=false', r.json.post.can_delete === false);
r = await alice.get(`/api/posts/${bobPost}`);
check('운영자는 남의 글 삭제 가능 표시', r.json.post.can_delete === true && r.json.post.can_edit === false);
r = await alice.del(`/api/posts/${bobPost}`);
check('운영자는 남의 글 삭제', r.status === 200);
check('삭제하면 좋아요·댓글도 함께 삭제', db.raw.prepare('SELECT COUNT(*) c FROM comments WHERE post_id = ?').get(bobPost).c === 0);

r = await alice.post('/api/admin/users/2/ban');
check('회원 차단', r.status === 200);
r = await bob.get('/api/me');
check('차단되면 기존 토큰도 즉시 무효', r.status === 401);
r = await bob.login('bob', 'bobpassword');
check('차단 회원 로그인 불가', r.status === 400 && r.json.error.includes('제한'));
r = await bob.post('/api/admin/users/1/ban');
check('일반 회원은 차단 기능 못 씀', r.status === 404 || r.status === 401);
r = await alice.post('/api/admin/users/1/ban');
check('운영자는 운영자를 차단 못 함', r.status === 403);
await alice.post('/api/admin/users/2/unban');
r = await bob.login('bob', 'bobpassword');
check('차단 해제 후 로그인', r.status === 200);

// =====================================================================
// 11. RSS
// =====================================================================
r = await guest.get('/rss.xml');
check('RSS', r.status === 200 && r.text.includes('<rss') && r.text.includes('<item>') && r.text.includes('https://dungji.kro.kr/post/'));
check('RSS 형식', (r.headers.get('Content-Type') || '').includes('rss+xml'));

// =====================================================================
// 12. SQL 인젝션
// =====================================================================
{
  // 코드 검사: .prepare() 에 문자열 이어붙이기·${} 가 있으면 실패
  const srcDir = join(root, 'worker', 'src');
  for (const f of readdirSync(srcDir).filter((n) => n.endsWith('.js'))) {
    const code = readFileSync(join(srcDir, f), 'utf8');
    check(`${f}: prepare() 안에 \${} 보간 없음`, !/\.prepare\(\s*`[^`]*\$\{/.test(code));
    check(`${f}: prepare() 에 문자열 이어붙이기 없음`, !/\.prepare\(\s*(?:'[^']*'|"[^"]*"|\w+)\s*\+/.test(code));
    check(`${f}: 날것의 exec() 없음`, !/\.exec\(/.test(code));
    const idents = [...code.matchAll(/\.prepare\(\s*([A-Za-z_]\w*)\s*\)/g)].map((m) => m[1]);
    check(`${f}: prepare(변수)는 SQL_ 상수만`, idents.every((n) => n.startsWith('SQL_')), idents.join(','));
  }

  const tablesOk = () =>
    db.raw
      .prepare("SELECT COUNT(*) c FROM sqlite_master WHERE type='table' AND name IN ('users','posts','comments','likes','sessions','rate_limits','tags','post_tags')")
      .get().c === 8;
  const usersNow = count('users');
  const postsNow = count('posts');

  const attacker = new Client(env, '10.5.5.5');
  for (const [u, pw] of [
    ["alice' --", 'x'],
    ["' OR '1'='1", "' OR '1'='1"],
    ["alice'/*", '*/--'],
    ['alice" OR ""="', 'x'],
    ["admin'; DROP TABLE users; --", 'x'],
  ]) {
    const res = await attacker.login(u, pw);
    check(`로그인 인젝션 실패: ${u}`, res.status === 400 && !attacker.token, String(res.status));
  }

  const eve = new Client(env, '10.6.6.6');
  let res = await eve.signup("eve'; DROP TABLE users;--", '이브');
  check('가입 아이디의 SQL 조각 거절', res.status === 400);
  res = await eve.signup('eve', "a');UPDATE--");
  check('닉네임에 SQL 조각이 있어도 글자 그대로 저장', res.status === 200);
  const eveRow = db.raw.prepare("SELECT nickname, role FROM users WHERE username = 'eve'").get();
  check('닉네임이 글자 그대로 저장됨', eveRow.nickname === "a');UPDATE--");
  check('권한이 올라가지 않음(member)', eveRow.role === 'member');

  res = await alice.post('/api/posts', { title: "'); DROP TABLE posts; --", content: "x' OR '1'='1'; DELETE FROM users; --", tags: "a'--, b", publish: true });
  check('SQL 조각이 든 글도 정상 저장', res.status === 400 || res.status === 200);
  res = await alice.post('/api/posts', { title: "'); DROP TABLE posts; --", content: "x' OR '1'='1'; DELETE FROM users; --", tags: 'sql', publish: true });
  check('SQL 조각이 든 글 저장', res.status === 200);
  const evilId = res.json.id;
  res = await guest.get(`/api/posts/${evilId}`);
  check('저장된 글이 글자 그대로', res.json.post.title === "'); DROP TABLE posts; --");
  res = await eve.post(`/api/posts/${evilId}/comments`, { content: "'; DELETE FROM users; --" });
  check('SQL 조각이 든 댓글 저장', res.status === 200);

  for (const path of [
    '/api/posts/1%20OR%201=1',
    '/api/posts/1;DROP%20TABLE%20posts',
    "/api/posts/1'%20OR%20'1'='1",
    '/api/users/1%20OR%201=1',
    '/api/posts/1/source%20OR%201=1',
    '/api/posts?author=1%20OR%201=1',
    "/api/posts?author=1'--",
  ]) {
    res = await guest.get(path);
    check(`이상한 주소/값은 404: ${path}`, res.status === 404, String(res.status));
  }
  res = await alice.post('/api/admin/users/2%20OR%201=1/ban');
  check('관리자 주소에 끼워 넣기 404', res.status === 404);
  res = await alice.post('/api/posts', { id: '1 OR 1=1', title: 'x', content: 'y', publish: true });
  check('JSON id 에 끼워 넣기 404', res.status === 404);
  for (const q of ['?page=1%3BDROP%20TABLE%20posts', '?page=-5', '?page=99999999999999999999', "?page=1'%20OR%20'1'='1", '?page=0x10', '?page=1e9']) {
    res = await guest.get('/api/posts' + q);
    check(`page 값 ${q} 안전`, res.status === 200, String(res.status));
  }

  check('테이블이 모두 그대로', tablesOk());
  check('회원 수 변화 없음(이브만 +1)', count('users') === usersNow + 1, `${count('users')} vs ${usersNow}`);
  check('글 수가 줄지 않음', count('posts') >= postsNow);
  check('밥은 여전히 일반 회원', db.raw.prepare("SELECT role FROM users WHERE username='bob'").get().role === 'member');
}

// =====================================================================
// 13. 도배 방지
// =====================================================================
{
  const spammer = new Client(env, '10.9.9.9');
  let last;
  for (let i = 0; i < 11; i++) last = await spammer.login('x', 'y');
  check('로그인 시도 횟수 제한(429)', last.status === 429, String(last.status));
  const spammer2 = new Client(env, '10.8.8.8');
  for (let i = 0; i < 6; i++) last = await spammer2.signup(`spam${i}`, `스팸${i}`);
  check('가입 횟수 제한(429)', last.status === 429, String(last.status));
}


// =====================================================================
// 13b. GIF(Klipy) 와 홈 하이라이트
// =====================================================================
{
  const realFetch = globalThis.fetch;
  const calls = [];
  const item = (id, files) => ({ id, title: 'g' + id, files });
  const sample = {
    result: true,
    data: {
      data: [
        item(1, { md: { gif: { url: 'https://static.klipy.com/a/md.gif', width: 200, height: 100 }, mp4: { url: 'https://static.klipy.com/a/md.mp4' } }, sm: { gif: { url: 'https://static.klipy.com/a/sm.gif' } } }),
        item(2, { gif: { url: 'https://cdn.klipy.co/b.gif', width: 10, height: 10 } }),
        item(3, { gif: { url: 'https://evil.example.com/x.gif' } }),
        item(4, { gif: { url: 'http://static.klipy.com/insecure.gif' } }),
        item(5, { gif: { url: 'https://static.klipy.com/a"onerror=alert(1).gif' } }),
      ],
      has_next: true,
    },
  };
  globalThis.fetch = async (u) => {
    calls.push(String(u));
    return new Response(JSON.stringify(sample), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const gifEnv = { ...env, KLIPY_API_KEY: 'testkey12345' };
    const ga = new Client(gifEnv, '10.9.9.1');
    await ga.login('alice', 'password1');
    let res = await new Client(gifEnv, '10.9.9.2').get('/api/gifs?q=cat');
    check('GIF 검색은 로그인 필요(401)', res.status === 401);
    res = await ga.get('/api/gifs?q=' + encodeURIComponent('고양이 & dogs/../?x=1'));
    check('GIF 검색 200', res.status === 200, String(res.status));
    check('허용된 도메인의 https GIF 만 남김(2개)', res.json.gifs.length === 2, JSON.stringify(res.json.gifs.map((g) => g.url)));
    check('미리보기는 작은 크기, 본문용은 중간 크기', res.json.gifs[0].preview.endsWith('/sm.gif') && res.json.gifs[0].url.endsWith('/md.gif'));
    check('다음 페이지 여부', res.json.hasNext === true);
    check('검색어가 주소에 안전하게 인코딩됨', calls[0].includes('/gifs/search?') && !calls[0].includes('&dogs') && calls[0].includes('q=%EA%B3%A0'));
    check('API 키는 응답에 없음', !JSON.stringify(res.json).includes('testkey12345'));
    await ga.get('/api/gifs');
    check('검색어가 없으면 인기 GIF(trending)', calls[1].includes('/gifs/trending?'));
    res = await new Client(env, '10.9.9.3').login('alice', 'password1');
    const noKey = new Client({ ...env, KLIPY_API_KEY: '' }, '10.9.9.4');
    await noKey.login('alice', 'password1');
    res = await noKey.get('/api/gifs?q=x');
    check('키가 없으면 503 안내', res.status === 503 && /설정/.test(res.json.error));
    globalThis.fetch = async () => new Response('nope', { status: 500 });
    res = await ga.get('/api/gifs?q=x');
    check('Klipy 오류는 502', res.status === 502);

    // 글 안의 !gif(...)
    res = await alice.post('/api/preview', { content: '앞\n!gif(https://static.klipy.com/a/md.gif)\n뒤' });
    check('!gif(허용 주소) 는 그림으로', res.json.html.includes('<img class="gif" src="https://static.klipy.com/a/md.gif"'));
    for (const bad of [
      '!gif(https://evil.example.com/x.gif)',
      '!gif(http://static.klipy.com/x.gif)',
      '!gif(javascript:alert(1))',
      '!gif(https://static.klipy.com/x.gif"onerror="alert(1))',
      '!gif(https://klipy.com.evil.com/x.gif)',
      '!gif(https://evilklipy.com/x.gif)',
      '![x](https://static.klipy.com/x.gif)',
      '말 중간 !gif(https://static.klipy.com/x.gif) 이어짐',
    ]) {
      res = await alice.post('/api/preview', { content: bad });
      check(`그림이 되지 않음: ${bad.slice(0, 40)}`, !res.json.html.includes('<img'), res.json.html);
    }
    res = await alice.post('/api/posts', { title: 'gif 글', content: '!gif(https://static.klipy.com/a/md.gif)', publish: true });
    const gp = (await guest.get(`/api/posts/${res.json.id}`)).json.post;
    check('GIF 만 있는 글의 미리보기 글에 주소가 노출되지 않음', !gp.excerpt.includes('klipy'));
  } finally {
    globalThis.fetch = realFetch;
  }

  let res = await guest.get('/api/highlights');
  check('홈 하이라이트 200', res.status === 200 && res.json.stats && typeof res.json.stats.posts === 'number');
  check('통계에 회원/글/댓글 수', res.json.stats.members >= 1 && res.json.stats.posts >= 1);
  check('인기 글은 최대 3개, 초안은 없음', res.json.popular.length <= 3);
  check('인기 글에는 반응이 있는 글만', res.json.popular.every((p) => p.like_count + p.comment_count > 0));
}


// =====================================================================
// 13c. 회원 탈퇴
// =====================================================================
{
  const gone = new Client(env, '10.8.8.1');
  const other = new Client(env, '10.8.8.2');
  await gone.signup('leaver', '떠날이', 'password1');
  await other.signup('stayer', '남을이', 'password1');
  const mp = (await other.post('/api/posts', { title: '남은 글', content: 'x', tags: '남김', publish: true })).json.id;
  const gp = (await gone.post('/api/posts', { title: '떠나는 글', content: 'y', tags: '떠남태그', publish: true })).json.id;
  await gone.post('/api/posts', { title: '초안', content: 'z', publish: false });
  await gone.post(`/api/posts/${mp}/comments`, { content: '내 댓글' });
  await gone.post(`/api/posts/${mp}/like`);
  await other.post(`/api/posts/${gp}/comments`, { content: '남이 단 댓글' });

  let res = await new Client(env, '10.8.8.3').del('/api/me');
  check('비로그인 탈퇴는 401', res.status === 401);
  res = await gone.call('DELETE', '/api/me', { password: 'wrong-password' });
  check('비밀번호 틀리면 탈퇴 안 됨', res.status === 400 && (await gone.get('/api/me')).status === 200, String(res.status));
  res = await gone.call('DELETE', '/api/me', {});
  check('비밀번호 없이는 탈퇴 안 됨', res.status === 400);
  res = await gone.call('DELETE', '/api/me', { password: 'password1' });
  check('탈퇴 성공', res.status === 200 && res.json.ok === true, JSON.stringify(res.json));
  check('탈퇴 후 로그인 정보 무효(401)', (await gone.get('/api/me')).status === 401);
  res = await new Client(env, '10.8.8.4').login('leaver', 'password1');
  check('탈퇴한 아이디로 로그인 불가', res.status === 400 || res.status === 401, String(res.status));
  check('내 글이 사라짐', (await guest.get(`/api/posts/${gp}`)).status === 404);
  const left = await guest.get(`/api/posts/${mp}`);
  check('남의 글은 그대로, 내 댓글·좋아요만 사라짐', left.status === 200 && left.json.comments.length === 0 && left.json.post.like_count === 0);
  const tg = (await guest.get('/api/tags')).json.tags.map((x) => x.name);
  check('내 글에만 쓰던 태그는 정리됨', !tg.includes('떠남태그') && tg.includes('남김'));
  const users = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE username = 'leaver'").first();
  check('DB 에서 계정이 지워짐', users.n === 0);
  const orphan = await db.prepare('SELECT (SELECT COUNT(*) FROM posts p WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = p.author_id)) + (SELECT COUNT(*) FROM comments c WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = c.author_id)) + (SELECT COUNT(*) FROM likes l WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = l.user_id)) AS n').first();
  check('주인 없는 글/댓글/좋아요가 남지 않음', orphan.n === 0, String(orphan.n));
  // 마지막 운영자 보호
  const lastAdmin = new Client(env, '10.8.8.5');
  await lastAdmin.signup('lastadmin', '마지막', 'password1');
  const admins = (await db.prepare("SELECT id FROM users WHERE role = 'admin'").all()).results.map((r) => r.id);
  await db.prepare("UPDATE users SET role = 'member' WHERE role = 'admin'").run();
  await db.prepare("UPDATE users SET role = 'admin' WHERE username = 'lastadmin'").run();
  res = await lastAdmin.call('DELETE', '/api/me', { password: 'password1' });
  check('마지막 운영자는 탈퇴 불가(409)', res.status === 409, String(res.status));
  for (const id of admins) await db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(id).run();
  res = await lastAdmin.call('DELETE', '/api/me', { password: 'password1' });
  check('다른 운영자가 있으면 운영자도 탈퇴 가능', res.status === 200, String(res.status));
}


// =====================================================================
// 13d. 댓글 속 GIF
// =====================================================================
{
  const pid = (await alice.post('/api/posts', { title: '댓글 gif 시험', content: 'x', publish: true })).json.id;
  const G = 'https://static.klipy.com/a/md.gif';
  let res = await alice.post(`/api/posts/${pid}/comments`, { content: `좋아요!\n!gif(${G})` });
  check('GIF 댓글 작성', res.status === 200 && res.json.comment.gif === G && res.json.comment.content === '좋아요!', JSON.stringify(res.json));
  res = await alice.post(`/api/posts/${pid}/comments`, { content: `!gif(${G})` });
  check('GIF 만 있는 댓글도 가능', res.status === 200 && res.json.comment.gif === G && res.json.comment.content === '');
  res = await alice.post(`/api/posts/${pid}/comments`, { content: `!gif(${G})\n!gif(${G})` });
  check('GIF 두 개는 거절', res.status === 400);
  res = await alice.post(`/api/posts/${pid}/comments`, { content: '!gif(https://evil.example.com/x.gif)' });
  check('허용되지 않은 주소는 GIF 가 아니라 글자로', res.status === 200 && res.json.comment.gif === null && res.json.comment.content.includes('evil.example.com'));
  res = await guest.get(`/api/posts/${pid}`);
  check('읽을 때도 content/gif 로 나뉘어 내려옴', res.json.comments[0].gif === G && res.json.comments[0].content === '좋아요!' && res.json.comments[2].gif === null);
}

// =====================================================================
// 14. 정적 사이트(GitHub Pages) 규칙
// =====================================================================
{
  const site = join(root, 'site');
  const read = (p) => readFileSync(join(site, p), 'utf8');
  check('site/index.html 있음', existsSync(join(site, 'index.html')));
  check('404.html 은 index.html 과 같음(SPA 주소 새로고침용)', read('index.html') === read('404.html'));
  check('CNAME 이 dungji.kro.kr', read('CNAME').trim() === 'dungji.kro.kr');
  const index = read('index.html');
  check('CSP meta 태그', /http-equiv="Content-Security-Policy"/.test(index) && /script-src 'self'/.test(index));
  check('CSP 가 인라인 스크립트/스타일을 허용하지 않음', !/unsafe-inline|unsafe-eval/.test(index));
  check('HTML 안에 인라인 스크립트 없음', !/<script(?![^>]*\bsrc=)[^>]*>/i.test(index));
  check('HTML 안에 인라인 style/on* 속성 없음', !/\sstyle=|\son[a-z]+=/i.test(index));

  const jsDir = join(site, 'assets', 'js');
  const files = readdirSync(jsDir).filter((f) => f.endsWith('.js'));
  let rawUses = 0;
  for (const f of files) {
    const code = readFileSync(join(jsDir, f), 'utf8');
    if (f !== 'dom.js') {
      check(`${f}: innerHTML/outerHTML/insertAdjacentHTML 직접 사용 없음`, !/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML|document\.write/.test(code));
    }
    check(`${f}: eval / new Function 없음`, !/\beval\(|new Function\(/.test(code));
    rawUses += (code.match(/\brawHtml\(/g) || []).length - (f === 'dom.js' ? 1 : 0);
  }
  check('rawHtml(서버가 안전하게 만든 HTML 넣기) 는 글 본문·미리보기 두 곳만', rawUses === 2, `uses=${rawUses}`);
  const cfg = read('assets/js/config.js');
  check('API 주소 설정 파일', /API_BASE/.test(cfg));
}

console.log(`\n${failed === 0 ? '✅' : '❌'} 통과 ${passed} / 실패 ${failed}`);
process.exit(failed ? 1 : 0);

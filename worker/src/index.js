// 둥지 API — Cloudflare Worker + D1
// 화면(GitHub Pages)이 fetch 로 이 API 를 부르고, 로그인은 "Authorization: Bearer 토큰" 헤더로 해요.
// 쿠키를 쓰지 않아서 다른 사이트에서 몰래 요청을 보내는 공격(CSRF)이 통하지 않아요.

import { renderMarkdown, makeExcerpt, esc } from './markdown.js';
import {
  hashPassword,
  verifyPassword,
  dummyHash,
  iterationsFrom,
  createSession,
  findSessionUser,
  destroySession,
  bearerToken,
  allow,
  now,
} from './security.js';
import { SITE_NAME, SITE_TAGLINE, PAGE_SIZE, LIMITS, RATE } from './config.js';
import { parseTags, isValidTag } from './tags.js';
import { searchGifs, splitGif } from './gifs.js';

// ---------- 응답 도우미 ----------

const BASE_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function corsHeaders(request, env) {
  const h = { Vary: 'Origin' };
  const origin = request.headers.get('Origin');
  if (origin && allowedOrigins(env).includes(origin)) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    h['Access-Control-Allow-Methods'] = 'GET, POST, DELETE, OPTIONS';
    h['Access-Control-Max-Age'] = '86400';
  }
  return h;
}

const reply = (ctx, data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, ...ctx.cors } });

const fail = (ctx, error, status = 400) => reply(ctx, { error }, status);
const notFound = (ctx) => fail(ctx, '찾을 수 없어요.', 404);
const forbidden = (ctx) => fail(ctx, '이 작업을 할 권한이 없어요.', 403);
const unauthorized = (ctx) => fail(ctx, '로그인이 필요해요.', 401);
const tooMany = (ctx) => fail(ctx, '짧은 시간에 요청이 너무 많았어요. 잠시 후에 다시 시도해 주세요.', 429);

const str = (v) => (typeof v === 'string' ? v : '');
const parseId = (s) => (/^[1-9]\d{0,12}$/.test(String(s)) ? Number(s) : null);
const pageNumber = (url) => Math.min(1000, Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1));
const clientIp = (request) => request.headers.get('CF-Connecting-IP') || 'local';
const charLen = (s) => [...s].length;

const publicUser = (id, nickname, role) => ({ id, nickname, role });
const splitTags = (names) => (names ? names.split(',') : []);

// ---------- SQL ----------
// 규칙: 쿼리는 항상 "고정된 문장 + ? 자리표시자 + .bind(값)" 으로만 씁니다.
// 사용자 입력을 문자열에 이어 붙이는 곳이 없어야 하고, test/run.mjs 가 이를 자동으로 검사해요.
// 공개 목록은 모두 status = 'published' 만 보여 줍니다(초안은 글쓴이만).

const LIST_COLUMNS = `
  SELECT p.id, p.title, p.excerpt, p.created_at, p.author_id, u.nickname, u.role AS author_role,
         (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count,
         (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) AS comment_count,
         (SELECT GROUP_CONCAT(t.name, ',') FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id) AS tag_names
    FROM posts p JOIN users u ON u.id = p.author_id`;
const LIST_ORDER = ' ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?';
const SQL_LIST_ALL = LIST_COLUMNS + " WHERE p.status = 'published'" + LIST_ORDER;
const SQL_LIST_BY_AUTHOR = LIST_COLUMNS + " WHERE p.status = 'published' AND p.author_id = ?" + LIST_ORDER;
const SQL_LIST_BY_TAG =
  LIST_COLUMNS + " JOIN post_tags pt2 ON pt2.post_id = p.id WHERE p.status = 'published' AND pt2.tag_id = ?" + LIST_ORDER;
const SQL_POPULAR_POSTS =
  LIST_COLUMNS +
  " WHERE p.status = 'published' ORDER BY (like_count * 2 + comment_count) DESC, p.created_at DESC, p.id DESC LIMIT 3";
const SQL_STATS = `
  SELECT (SELECT COUNT(*) FROM posts WHERE status = 'published') AS posts,
         (SELECT COUNT(*) FROM comments c JOIN posts p ON p.id = c.post_id WHERE p.status = 'published') AS comments,
         (SELECT COUNT(*) FROM users WHERE status = 'active') AS members`;
const SQL_LIST_DRAFTS =
  "SELECT id, title, excerpt, updated_at FROM posts WHERE author_id = ? AND status = 'draft' ORDER BY updated_at DESC, id DESC LIMIT 100";
// 공개된 글에 한 번이라도 쓰인 태그만 찾아요 (초안에만 있는 태그는 없는 것처럼)
const SQL_TAG_PUBLIC = `
  SELECT t.id, t.name FROM tags t
   WHERE t.name = ?
     AND EXISTS (SELECT 1 FROM post_tags pt JOIN posts p ON p.id = pt.post_id
                  WHERE pt.tag_id = t.id AND p.status = 'published')`;
const SQL_POPULAR_TAGS = `
  SELECT t.name, COUNT(*) AS n
    FROM tags t JOIN post_tags pt ON pt.tag_id = t.id JOIN posts p ON p.id = pt.post_id
   WHERE p.status = 'published'
   GROUP BY t.id ORDER BY n DESC, t.name LIMIT 12`;
const SQL_POST = `
  SELECT p.*, u.nickname, u.role AS author_role,
         (SELECT COUNT(*) FROM likes l WHERE l.post_id = p.id) AS like_count,
         (SELECT GROUP_CONCAT(t.name, ',') FROM post_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.post_id = p.id) AS tag_names
    FROM posts p JOIN users u ON u.id = p.author_id WHERE p.id = ?`;
const SQL_COMMENTS = `
  SELECT c.id, c.author_id, c.content, c.created_at, u.nickname, u.role AS author_role
    FROM comments c JOIN users u ON u.id = c.author_id
   WHERE c.post_id = ? ORDER BY c.created_at ASC, c.id ASC LIMIT 500`;
const SQL_ADMIN_USERS = `
  SELECT u.id, u.username, u.nickname, u.role, u.status, u.created_at,
         (SELECT COUNT(*) FROM posts p WHERE p.author_id = u.id AND p.status = 'published') AS post_count
    FROM users u ORDER BY u.created_at DESC, u.id DESC LIMIT 500`;
const SQL_RSS = `
  SELECT p.id, p.title, p.excerpt, p.created_at, u.nickname
    FROM posts p JOIN users u ON u.id = p.author_id
   WHERE p.status = 'published'
   ORDER BY p.created_at DESC, p.id DESC LIMIT 20`;

const getPost = (db, id) => db.prepare(SQL_POST).bind(id).first();

const draftCountOf = async (db, userId) =>
  (await db.prepare("SELECT COUNT(*) AS c FROM posts WHERE author_id = ? AND status = 'draft'").bind(userId).first()).c;

// 태그를 통째로 바꿔 저장 (안 쓰는 태그는 정리)
async function saveTags(db, postId, tags) {
  const stmts = [db.prepare('DELETE FROM post_tags WHERE post_id = ?').bind(postId)];
  for (const name of tags) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)').bind(name));
    stmts.push(
      db
        .prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) SELECT ?, id FROM tags WHERE name = ?')
        .bind(postId, name),
    );
  }
  stmts.push(db.prepare('DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM post_tags)'));
  await db.batch(stmts);
}

// ---------- 목록 모양 만들기 ----------

const listItem = (r) => ({
  id: r.id,
  title: r.title,
  excerpt: r.excerpt,
  created_at: r.created_at,
  author: publicUser(r.author_id, r.nickname, r.author_role),
  like_count: r.like_count,
  comment_count: r.comment_count,
  tags: splitTags(r.tag_names),
});

async function listPosts(db, { authorId = null, tagId = null, page }) {
  const offset = (page - 1) * PAGE_SIZE;
  const lim = PAGE_SIZE + 1;
  let stmt;
  if (tagId !== null) stmt = db.prepare(SQL_LIST_BY_TAG).bind(tagId, lim, offset);
  else if (authorId !== null) stmt = db.prepare(SQL_LIST_BY_AUTHOR).bind(authorId, lim, offset);
  else stmt = db.prepare(SQL_LIST_ALL).bind(lim, offset);
  const { results } = await stmt.all();
  return { posts: results.slice(0, PAGE_SIZE).map(listItem), hasNext: results.length > PAGE_SIZE, page };
}

// ---------- 회원 ----------

const sessionReply = (ctx, token, u) =>
  reply(ctx, { token, user: { id: u.id, username: u.username, nickname: u.nickname, role: u.role } });

async function signup(ctx) {
  const { db, request, env, body } = ctx;
  const username = str(body.username).trim();
  const nickname = str(body.nickname).trim().replace(/\s+/g, ' ');
  const password = str(body.password);

  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return fail(ctx, '아이디는 영문, 숫자, 밑줄(_) 3~20자로 만들어 주세요.');
  const nlen = charLen(nickname);
  if (nlen < LIMITS.nicknameMin || nlen > LIMITS.nicknameMax || /[\u0000-\u001f\u007f]/.test(nickname))
    return fail(ctx, `닉네임은 ${LIMITS.nicknameMin}~${LIMITS.nicknameMax}자로 지어 주세요.`);
  if (/운영자|관리자|admin|둥지지기/i.test(nickname)) return fail(ctx, '사용할 수 없는 닉네임이에요.');
  if (password.length < LIMITS.passwordMin || password.length > LIMITS.passwordMax)
    return fail(ctx, `비밀번호는 ${LIMITS.passwordMin}자 이상으로 해 주세요.`);

  if (!(await allow(db, 'signup', clientIp(request), RATE.signup))) return tooMany(ctx);

  let row;
  try {
    row = await db
      .prepare('INSERT INTO users (username, nickname, password_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id')
      .bind(username, nickname, await hashPassword(password, iterationsFrom(env)), now())
      .first();
  } catch (e) {
    if (String(e && e.message).includes('UNIQUE')) return fail(ctx, '이미 사용 중인 아이디예요.');
    throw e;
  }
  const s = await createSession(db, row.id);
  return sessionReply(ctx, s.token, { id: row.id, username, nickname, role: 'member' });
}

async function login(ctx) {
  const { db, request, env, body } = ctx;
  const username = str(body.username).trim();
  const password = str(body.password);

  if (!(await allow(db, 'login', clientIp(request), RATE.login))) return tooMany(ctx);

  const u = username ? await db.prepare('SELECT * FROM users WHERE username = ?').bind(username).first() : null;
  const ok = await verifyPassword(
    password.slice(0, LIMITS.passwordMax),
    u ? u.password_hash : await dummyHash(iterationsFrom(env)),
  );
  if (!u || !ok) return fail(ctx, '아이디 또는 비밀번호가 맞지 않아요.');
  if (u.status === 'banned') return fail(ctx, '이용이 제한된 계정이에요.');

  const s = await createSession(db, u.id);
  return sessionReply(ctx, s.token, u);
}

async function logout(ctx) {
  await destroySession(ctx.db, bearerToken(ctx.request));
  return reply(ctx, { ok: true });
}

const me = (ctx) => {
  const u = ctx.user;
  return u ? reply(ctx, { user: { id: u.id, username: u.username, nickname: u.nickname, role: u.role } }) : unauthorized(ctx);
};

// 회원 탈퇴: 비밀번호를 다시 확인하고, 내 글·댓글·좋아요·로그인 정보를 모두 지워요(되돌릴 수 없어요).
async function accountDelete(ctx) {
  const { db, user, request, env, body } = ctx;
  if (!user) return unauthorized(ctx);
  if (!(await allow(db, 'login', clientIp(request), RATE.login))) return tooMany(ctx);
  const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  const ok = await verifyPassword(str(body.password).slice(0, LIMITS.passwordMax), row ? row.password_hash : await dummyHash(iterationsFrom(env)));
  if (!row || !ok) return fail(ctx, '비밀번호가 맞지 않아요.');
  if (user.role === 'admin') {
    const other = await db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id <> ?").bind(user.id).first();
    if (!other.n) return fail(ctx, '마지막 운영자는 탈퇴할 수 없어요. 다른 운영자를 먼저 지정해 주세요.', 409);
  }
  await db.batch([
    db.prepare('DELETE FROM likes WHERE post_id IN (SELECT id FROM posts WHERE author_id = ?)').bind(user.id),
    db.prepare('DELETE FROM likes WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM comments WHERE post_id IN (SELECT id FROM posts WHERE author_id = ?)').bind(user.id),
    db.prepare('DELETE FROM comments WHERE author_id = ?').bind(user.id),
    db.prepare('DELETE FROM post_tags WHERE post_id IN (SELECT id FROM posts WHERE author_id = ?)').bind(user.id),
    db.prepare('DELETE FROM posts WHERE author_id = ?').bind(user.id),
    db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    db.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
    db.prepare('DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM post_tags)'),
  ]);
  return reply(ctx, { ok: true });
}

async function userInfo(ctx) {
  const id = parseId(ctx.params[0]);
  const owner = id && (await ctx.db.prepare('SELECT id, nickname, role FROM users WHERE id = ?').bind(id).first());
  if (!owner) return notFound(ctx);
  const out = { user: publicUser(owner.id, owner.nickname, owner.role) };
  if (ctx.user && ctx.user.id === id) out.draft_count = await draftCountOf(ctx.db, id);
  return reply(ctx, out);
}

// ---------- 글 목록 / 읽기 ----------

async function postsList(ctx) {
  const { db, url } = ctx;
  const page = pageNumber(url);
  const tagName = url.searchParams.get('tag');
  const authorParam = url.searchParams.get('author');

  if (tagName !== null) {
    const tag = isValidTag(tagName) && (await db.prepare(SQL_TAG_PUBLIC).bind(tagName).first());
    if (!tag) return notFound(ctx);
    return reply(ctx, { ...(await listPosts(db, { tagId: tag.id, page })), tag: tag.name });
  }
  if (authorParam !== null) {
    const id = parseId(authorParam);
    const owner = id && (await db.prepare('SELECT id, nickname FROM users WHERE id = ?').bind(id).first());
    if (!owner) return notFound(ctx);
    return reply(ctx, { ...(await listPosts(db, { authorId: id, page })), author: { id: owner.id, nickname: owner.nickname } });
  }
  return reply(ctx, await listPosts(db, { page }));
}

// 홈 화면용: 요즘 인기 글(좋아요·댓글이 있는 글만)과 둥지 숫자
async function highlights(ctx) {
  const { results } = await ctx.db.prepare(SQL_POPULAR_POSTS).all();
  const stats = await ctx.db.prepare(SQL_STATS).first();
  return reply(ctx, {
    popular: results.filter((r) => r.like_count + r.comment_count > 0).map(listItem),
    stats: { posts: stats.posts, comments: stats.comments, members: stats.members },
  });
}

// GIF 검색 (로그인한 회원만, Klipy API 키는 서버에만 있어요)
async function gifSearch(ctx) {
  if (!ctx.user) return unauthorized(ctx);
  if (!(await allow(ctx.db, 'gif', String(ctx.user.id), RATE.gif))) return tooMany(ctx);
  const q = (ctx.url.searchParams.get('q') || '').trim().slice(0, 50);
  const r = await searchGifs(ctx.env, { q, page: pageNumber(ctx.url), userId: ctx.user.id });
  if (r.status !== 200) return fail(ctx, r.error, r.status);
  return reply(ctx, { gifs: r.gifs, hasNext: r.hasNext, page: r.page });
}

async function tagsPopular(ctx) {
  const { results } = await ctx.db.prepare(SQL_POPULAR_TAGS).all();
  return reply(ctx, { tags: results.map((t) => ({ name: t.name, n: t.n })) });
}

async function postGet(ctx) {
  const { db, user } = ctx;
  const id = parseId(ctx.params[0]);
  const post = id && (await getPost(db, id));
  if (!post) return notFound(ctx);
  const isOwner = Boolean(user && user.id === post.author_id);
  // 초안은 글쓴이 본인에게만 보입니다 (없는 글처럼 404)
  if (post.status === 'draft' && !isOwner) return notFound(ctx);

  const isDraft = post.status === 'draft';
  const comments = isDraft ? [] : (await db.prepare(SQL_COMMENTS).bind(id).all()).results;
  const liked =
    user && !isDraft
      ? Boolean(await db.prepare('SELECT 1 AS x FROM likes WHERE post_id = ? AND user_id = ?').bind(id, user.id).first())
      : false;

  return reply(ctx, {
    post: {
      id: post.id,
      title: post.title,
      html: renderMarkdown(post.content),
      excerpt: post.excerpt,
      status: post.status,
      created_at: post.created_at,
      updated_at: post.updated_at,
      edited: !isDraft && post.updated_at - post.created_at > 60,
      author: publicUser(post.author_id, post.nickname, post.author_role),
      like_count: post.like_count,
      tags: splitTags(post.tag_names),
      liked,
      can_edit: isOwner,
      can_delete: Boolean(user && (isOwner || user.role === 'admin')),
    },
    comments: comments.map((c) => ({
      id: c.id,
      ...commentBody(c.content),
      created_at: c.created_at,
      author: publicUser(c.author_id, c.nickname, c.author_role),
      can_delete: Boolean(user && (user.id === c.author_id || user.role === 'admin')),
    })),
  });
}

// 수정 화면용 원문 (글쓴이만)
async function postSource(ctx) {
  if (!ctx.user) return unauthorized(ctx);
  const id = parseId(ctx.params[0]);
  const post = id && (await getPost(ctx.db, id));
  if (!post) return notFound(ctx);
  if (post.author_id !== ctx.user.id) return forbidden(ctx);
  return reply(ctx, {
    id: post.id,
    title: post.title,
    content: post.content,
    tags: splitTags(post.tag_names),
    status: post.status,
  });
}

// ---------- 글 저장 (새 글 / 초안 / 수정) ----------

// 글쓰기 폼 읽기·검사. 초안은 비어 있어도 되고, 공개할 때는 제목·내용이 꼭 있어야 해요.
function readPostBody(body, asDraft) {
  const title = str(body.title).trim().replace(/\s+/g, ' ');
  const content = str(body.content).replace(/\r\n?/g, '\n').trim();
  const tagsRaw = Array.isArray(body.tags) ? body.tags.filter((t) => typeof t === 'string').join(',') : str(body.tags);
  const parsed = parseTags(tagsRaw);
  let error = '';
  if (parsed.error) error = parsed.error;
  else if (charLen(title) > LIMITS.titleMax) error = `제목은 ${LIMITS.titleMax}자까지 쓸 수 있어요.`;
  else if (charLen(content) > LIMITS.contentMax) error = `내용은 ${LIMITS.contentMax.toLocaleString('ko-KR')}자까지 쓸 수 있어요.`;
  else if (asDraft && !title && !content) error = '저장할 내용이 없어요.';
  else if (!asDraft && !title) error = '제목을 입력해 주세요.';
  else if (!asDraft && !content) error = '내용을 입력해 주세요.';
  return { title, content, tags: parsed.tags || [], error };
}

// 글 한 건을 저장해요. 성공하면 { id }, 초안이 너무 많으면 { error }.
async function persist(ctx, { existing, f, status }) {
  const { db, user } = ctx;
  const t = now();
  const publishing = status === 'published' && (!existing || existing.status === 'draft');
  let id;
  if (existing) {
    await db
      .prepare(
        'UPDATE posts SET title = ?, content = ?, excerpt = ?, status = ?, created_at = ?, updated_at = ? WHERE id = ? AND author_id = ?',
      )
      .bind(f.title, f.content, makeExcerpt(f.content), status, publishing ? t : existing.created_at, t, existing.id, user.id)
      .run();
    id = existing.id;
  } else {
    if (status === 'draft' && (await draftCountOf(db, user.id)) >= LIMITS.draftsMax) {
      return { error: `초안은 ${LIMITS.draftsMax}개까지 둘 수 있어요. 안 쓰는 초안을 지워 주세요.` };
    }
    const row = await db
      .prepare(
        'INSERT INTO posts (author_id, title, content, excerpt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id',
      )
      .bind(user.id, f.title, f.content, makeExcerpt(f.content), status, t, t)
      .first();
    id = row.id;
  }
  await saveTags(db, id, f.tags);
  return { id };
}

// POST /api/posts  { id?, title, content, tags, publish }
//  - id 없음: 새 초안(publish=false) 또는 새 글(publish=true)
//  - id 있음: 내 초안을 이어 저장/공개, 또는 이미 올린 글 수정(항상 공개 상태 유지)
async function postSave(ctx) {
  const { db, user, body } = ctx;
  if (!user) return unauthorized(ctx);

  let existing = null;
  if (body.id !== undefined && body.id !== null && body.id !== '') {
    const id = parseId(body.id);
    const p = id && (await getPost(db, id));
    if (!p) return notFound(ctx);
    if (p.author_id !== user.id) return forbidden(ctx);
    existing = p;
  }

  const asDraft = body.publish !== true && (!existing || existing.status === 'draft');
  const f = readPostBody(body, asDraft);
  if (f.error) return fail(ctx, f.error);

  const publishing = !asDraft && (!existing || existing.status === 'draft');
  if (publishing && !(await allow(db, 'post', user.id, RATE.post))) return tooMany(ctx);
  if (asDraft && !(await allow(db, 'autosave', user.id, RATE.autosave))) return tooMany(ctx);

  const r = await persist(ctx, { existing, f, status: asDraft ? 'draft' : 'published' });
  if (r.error) return fail(ctx, r.error);
  return reply(ctx, { id: r.id, status: asDraft ? 'draft' : 'published', savedAt: now() });
}

async function postDelete(ctx) {
  const { db, user } = ctx;
  if (!user) return unauthorized(ctx);
  const id = parseId(ctx.params[0]);
  const post = id && (await getPost(db, id));
  if (!post) return notFound(ctx);
  if (post.author_id !== user.id && user.role !== 'admin') return forbidden(ctx);
  await db.batch([
    db.prepare('DELETE FROM likes WHERE post_id = ?').bind(post.id),
    db.prepare('DELETE FROM comments WHERE post_id = ?').bind(post.id),
    db.prepare('DELETE FROM post_tags WHERE post_id = ?').bind(post.id),
    db.prepare('DELETE FROM posts WHERE id = ?').bind(post.id),
    db.prepare('DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM post_tags)'),
  ]);
  return reply(ctx, { ok: true, was_draft: post.status === 'draft' });
}

async function draftsList(ctx) {
  if (!ctx.user) return unauthorized(ctx);
  const { results } = await ctx.db.prepare(SQL_LIST_DRAFTS).bind(ctx.user.id).all();
  return reply(ctx, { drafts: results });
}

async function preview(ctx) {
  if (!ctx.user) return unauthorized(ctx);
  return reply(ctx, { html: renderMarkdown(str(ctx.body.content).slice(0, LIMITS.contentMax)) });
}

// ---------- 좋아요 / 댓글 ----------

async function likeToggle(ctx) {
  const { db, user } = ctx;
  if (!user) return unauthorized(ctx);
  const id = parseId(ctx.params[0]);
  const post = id && (await db.prepare('SELECT id, status FROM posts WHERE id = ?').bind(id).first());
  if (!post || post.status !== 'published') return notFound(ctx);

  const r = await db
    .prepare('INSERT OR IGNORE INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)')
    .bind(id, user.id, now())
    .run();
  let liked = true;
  if (r.meta.changes === 0) {
    await db.prepare('DELETE FROM likes WHERE post_id = ? AND user_id = ?').bind(id, user.id).run();
    liked = false;
  }
  const n = await db.prepare('SELECT COUNT(*) AS c FROM likes WHERE post_id = ?').bind(id).first();
  return reply(ctx, { liked, like_count: n.c });
}

// 저장된 댓글을 {content(글자), gif(주소 또는 null)} 로 나눠서 돌려줘요
function commentBody(raw) {
  const { text, gifs } = splitGif(raw);
  return { content: text, gif: gifs[0] || null };
}

async function commentCreate(ctx) {
  const { db, user, body } = ctx;
  if (!user) return unauthorized(ctx);
  const id = parseId(ctx.params[0]);
  const post = id && (await getPost(db, id));
  if (!post || post.status !== 'published') return notFound(ctx);

  const content = str(body.content).replace(/\r\n?/g, '\n').trim();
  if (!content) return fail(ctx, '댓글 내용을 입력해 주세요.');
  if (charLen(content) > LIMITS.commentMax) return fail(ctx, `댓글은 ${LIMITS.commentMax}자까지 쓸 수 있어요.`);
  if (splitGif(content).gifs.length > 1) return fail(ctx, 'GIF는 댓글 하나에 한 개만 넣을 수 있어요.');
  if (!(await allow(db, 'comment', user.id, RATE.comment))) return tooMany(ctx);

  const t = now();
  const row = await db
    .prepare('INSERT INTO comments (post_id, author_id, content, created_at) VALUES (?, ?, ?, ?) RETURNING id')
    .bind(id, user.id, content, t)
    .first();
  return reply(ctx, {
    comment: {
      id: row.id,
      ...commentBody(content),
      created_at: t,
      author: publicUser(user.id, user.nickname, user.role),
      can_delete: true,
    },
  });
}

async function commentDelete(ctx) {
  const { db, user } = ctx;
  if (!user) return unauthorized(ctx);
  const id = parseId(ctx.params[0]);
  const c = id && (await db.prepare('SELECT id, author_id FROM comments WHERE id = ?').bind(id).first());
  if (!c) return notFound(ctx);
  if (c.author_id !== user.id && user.role !== 'admin') return forbidden(ctx);
  await db.prepare('DELETE FROM comments WHERE id = ?').bind(id).run();
  return reply(ctx, { ok: true });
}

// ---------- 관리자 ----------

async function adminUsers(ctx) {
  if (!ctx.user || ctx.user.role !== 'admin') return notFound(ctx);
  const { results } = await ctx.db.prepare(SQL_ADMIN_USERS).all();
  return reply(ctx, { users: results });
}

async function adminBan(ctx) {
  const { db, user } = ctx;
  if (!user || user.role !== 'admin') return notFound(ctx);
  const id = parseId(ctx.params[0]);
  const target = id && (await db.prepare('SELECT id, role FROM users WHERE id = ?').bind(id).first());
  if (!target) return notFound(ctx);
  if (target.role === 'admin') return forbidden(ctx);
  const ban = ctx.params[1] === 'ban';
  await db.prepare('UPDATE users SET status = ? WHERE id = ?').bind(ban ? 'banned' : 'active', id).run();
  if (ban) await db.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id).run();
  return reply(ctx, { ok: true });
}

// ---------- RSS ----------

async function rss(ctx) {
  const { results } = await ctx.db.prepare(SQL_RSS).all();
  const site = String(ctx.env.SITE_URL || 'https://dungji.kro.kr').replace(/\/+$/, '');
  const items = results
    .map(
      (p) => `<item>
<title>${esc(p.title)}</title>
<link>${esc(site)}/post/${p.id}</link>
<guid isPermaLink="true">${esc(site)}/post/${p.id}</guid>
<pubDate>${new Date(p.created_at * 1000).toUTCString()}</pubDate>
<author>${esc(p.nickname)}</author>
<description>${esc(p.excerpt)}</description>
</item>`,
    )
    .join('\n');
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
<title>${esc(SITE_NAME)}</title>
<link>${esc(site)}/</link>
<description>${esc(SITE_TAGLINE)}</description>
<language>ko</language>
${items}
</channel></rss>`;
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// ---------- 라우터 ----------

const routes = [
  ['GET', /^\/$/, (ctx) => reply(ctx, { name: 'dungji-api', ok: true })],
  ['GET', /^\/api\/health$/, (ctx) => reply(ctx, { ok: true })],
  ['POST', /^\/api\/signup$/, signup],
  ['POST', /^\/api\/login$/, login],
  ['POST', /^\/api\/logout$/, logout],
  ['GET', /^\/api\/me$/, me],
  ['DELETE', /^\/api\/me$/, accountDelete],
  ['GET', /^\/api\/users\/(\d+)$/, userInfo],
  ['GET', /^\/api\/posts$/, postsList],
  ['POST', /^\/api\/posts$/, postSave],
  ['GET', /^\/api\/posts\/(\d+)$/, postGet],
  ['DELETE', /^\/api\/posts\/(\d+)$/, postDelete],
  ['GET', /^\/api\/posts\/(\d+)\/source$/, postSource],
  ['POST', /^\/api\/posts\/(\d+)\/like$/, likeToggle],
  ['POST', /^\/api\/posts\/(\d+)\/comments$/, commentCreate],
  ['DELETE', /^\/api\/comments\/(\d+)$/, commentDelete],
  ['GET', /^\/api\/drafts$/, draftsList],
  ['GET', /^\/api\/tags$/, tagsPopular],
  ['GET', /^\/api\/highlights$/, highlights],
  ['GET', /^\/api\/gifs$/, gifSearch],
  ['POST', /^\/api\/preview$/, preview],
  ['GET', /^\/api\/admin\/users$/, adminUsers],
  ['POST', /^\/api\/admin\/users\/(\d+)\/(ban|unban)$/, adminBan],
  ['GET', /^\/rss\.xml$/, rss],
];

const MAX_BODY = 200 * 1024;

export async function handle(request, env) {
  const url = new URL(request.url);
  const cors = corsHeaders(request, env);
  const ctx = { request, env, url, db: env.DB, cors, user: null, params: [], body: {} };

  try {
    if (!env.DB) return fail(ctx, 'D1 데이터베이스(DB 바인딩)가 연결되지 않았어요.', 500);

    // 브라우저 사전 확인(preflight)
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    let handler = null;
    let pathMatched = false;
    for (const [m, re, fn] of routes) {
      const match = path.match(re);
      if (!match) continue;
      pathMatched = true;
      if (m === request.method) {
        handler = fn;
        ctx.params = match.slice(1);
        break;
      }
    }
    if (!handler) return pathMatched ? fail(ctx, '허용되지 않는 요청이에요.', 405) : notFound(ctx);

    // 허용하지 않은 사이트에서 온 변경 요청은 쓰기 전에 막기
    const origin = request.headers.get('Origin');
    if (request.method !== 'GET' && origin && !allowedOrigins(env).includes(origin)) {
      return fail(ctx, '허용되지 않은 사이트에서 온 요청이에요.', 403);
    }

    ctx.user = await findSessionUser(env.DB, bearerToken(request));

    if (request.method === 'POST' || request.method === 'DELETE') {
      const text = await request.text();
      if (text.length > MAX_BODY) return fail(ctx, '요청이 너무 커요.', 413);
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
          ctx.body = parsed;
        } catch {
          return fail(ctx, '요청 형식이 올바르지 않아요.');
        }
      }
    }

    return await handler(ctx);
  } catch (e) {
    console.error(e);
    return fail(ctx, '서버에 문제가 생겼어요. 잠시 후에 다시 시도해 주세요.', 500);
  }
}

export default {
  fetch: (request, env) => handle(request, env),
};

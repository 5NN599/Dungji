import { h, rawHtml } from './dom.js';
import { api, token } from './api.js';
import { LIMITS } from './config.js';
import { editorView } from './editor.js';
import { gifPicker } from './gif-picker.js';

// ---------- 작은 조각들 ----------
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (u) => {
  const d = new Date(u * 1000);
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
};
const fmtDateTime = (u) => {
  const d = new Date(u * 1000);
  return `${fmtDate(u)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const enc = encodeURIComponent;

const authorLink = (a) => [h('a', { class: 'author', href: `/u/${a.id}` }, a.nickname), a.role === 'admin' ? h('span', { class: 'badge' }, '운영자') : null];
const tagLinks = (tags) => (tags && tags.length ? h('div', { class: 'tags' }, tags.map((t) => h('a', { class: 'tag', href: `/tag/${enc(t)}` }, `#${t}`))) : null);
const flash = (msg) => (msg ? h('p', { class: 'notice error', role: 'alert' }, msg) : null);

function birdEmpty(title, text, action) {
  return h('div', { class: 'empty' }, h('img', { src: '/assets/logo.svg', alt: '', width: 72, height: 63 }), h('h2', {}, title), h('p', {}, text), action);
}

function postCard(p) {
  return h(
    'article',
    { class: 'card' },
    h('a', { class: 'card-link', href: `/post/${p.id}` }, h('h2', {}, p.title), p.excerpt ? h('p', { class: 'excerpt' }, p.excerpt) : null),
    tagLinks(p.tags),
    h('div', { class: 'meta' }, authorLink(p.author), h('span', { class: 'dot' }, '·'), h('time', {}, fmtDate(p.created_at)), h('span', { class: 'spacer' }),
      h('span', { class: 'stat' }, `좋아요 ${p.like_count}`), h('span', { class: 'stat' }, `댓글 ${p.comment_count}`)),
  );
}

function listView(ctx, { data, heading, basePath, emptyText, tags = [], draftCount = 0, sectionTitle = null }) {
  const { posts, page, hasNext } = data;
  const pageHref = (n) => `${basePath}?page=${n}`;
  const pager =
    page > 1 || hasNext
      ? h('nav', { class: 'pager', 'aria-label': '페이지' },
          page > 1 ? h('a', { class: 'btn', href: pageHref(page - 1) }, '← 이전') : h('span'),
          h('span', { class: 'muted' }, `${page}쪽`),
          hasNext ? h('a', { class: 'btn', href: pageHref(page + 1) }, '다음 →') : h('span'))
      : null;
  return h('div', {},
    heading ? h('h1', { class: 'page-title' }, heading) : sectionTitle ? h('h2', { class: 'section-title' }, sectionTitle) : h('h1', { class: 'sr-only' }, '최근 글'),
    tags.length ? h('nav', { class: 'tag-row', 'aria-label': '태그' }, tags.map((t) => h('a', { class: 'tag', href: `/tag/${enc(t.name)}` }, `#${t.name}`))) : null,
    draftCount ? h('p', { class: 'draft-link' }, h('a', { href: '/drafts' }, `쓰다 만 초안 ${draftCount}개`)) : null,
    posts.length
      ? [h('div', { class: 'list' }, posts.map(postCard)), pager]
      : birdEmpty('아직 글이 없어요', emptyText || '첫 글을 써 보세요.',
          ctx.user ? h('a', { class: 'btn btn-primary', href: '/write' }, '글쓰기') : h('a', { class: 'btn btn-primary', href: '/signup' }, '가입하기')));
}

const pageOf = (q) => Math.min(1000, Math.max(1, parseInt(q.get('page'), 10) || 1));

// ---------- 페이지들: 각 함수는 {title, view, noindex?} 를 돌려줘요 ----------

export async function home(ctx) {
  const page = pageOf(ctx.query);
  const first = page === 1;
  const [data, tg, hl] = await Promise.all([
    api.get(`/api/posts?page=${page}`),
    first ? api.get('/api/tags') : { tags: [] },
    first ? api.get('/api/highlights').catch(() => null) : null,
  ]);
  const draftCount = ctx.user ? (await api.get(`/api/users/${ctx.user.id}`)).draft_count || 0 : 0;
  const list = listView(ctx, { data, basePath: '/', tags: tg.tags, draftCount, sectionTitle: first && data.posts.length ? '새로 올라온 글' : null });
  const view = first ? h('div', {}, hero(ctx, hl && hl.stats), popularSection(hl && hl.popular), list) : list;
  return { title: '', view };
}

function hero(ctx, stats) {
  const user = ctx.user;
  const nums = stats
    ? h('p', { class: 'hero-stats' }, h('span', {}, h('b', {}, String(stats.posts)), ' 글'), h('span', {}, h('b', {}, String(stats.comments)), ' 댓글'), h('span', {}, h('b', {}, String(stats.members)), ' 식구'))
    : null;
  return h('section', { class: 'hero' },
    h('img', { class: 'hero-bird', src: '/assets/logo.svg', alt: '', width: 96, height: 84 }),
    h('div', { class: 'hero-text' },
      h('h1', {}, user ? `${user.nickname}님, 오늘은 어떤 글을 쓸까요?` : '글이 머무는 작은 둥지'),
      h('p', {}, user ? '쓰다 만 이야기도, 지금 막 떠오른 생각도 편하게 올려 보세요.' : '읽는 건 누구나, 쓰는 건 식구가 되면 돼요. 아이디와 비밀번호만 있으면 바로 시작할 수 있어요.'),
      h('div', { class: 'hero-actions' },
        user ? h('a', { class: 'btn btn-primary', href: '/write' }, '글쓰기') : [h('a', { class: 'btn btn-primary', href: '/signup' }, '식구 되기'), h('a', { class: 'btn', href: '/login' }, '로그인')]),
      nums));
}

function popularSection(posts) {
  if (!posts || !posts.length) return null;
  return h('section', { class: 'popular', 'aria-label': '요즘 인기 있는 글' },
    h('h2', { class: 'section-title' }, '요즘 인기 있는 글'),
    h('div', { class: 'popular-grid' }, posts.map((p, i) =>
      h('a', { class: 'pop-card', href: `/post/${p.id}` },
        h('span', { class: 'pop-no' }, String(i + 1)),
        h('strong', {}, p.title),
        p.excerpt ? h('span', { class: 'excerpt' }, p.excerpt) : null,
        h('span', { class: 'meta' }, p.author.nickname, h('span', { class: 'spacer' }), `♥ ${p.like_count}`, ` 댓글 ${p.comment_count}`)))));
}

export async function tagPage(ctx, name) {
  const data = await api.get(`/api/posts?tag=${enc(name)}&page=${pageOf(ctx.query)}`);
  return { title: `#${data.tag}`, view: listView(ctx, { data, heading: `#${data.tag}`, basePath: `/tag/${enc(data.tag)}`, emptyText: '이 태그가 붙은 글이 없어요.' }) };
}

export async function userPage(ctx, id) {
  const [info, data] = await Promise.all([api.get(`/api/users/${id}`), api.get(`/api/posts?author=${enc(id)}&page=${pageOf(ctx.query)}`)]);
  const name = info.user.nickname;
  return {
    title: name,
    view: listView(ctx, {
      data, heading: `${name}님의 글`, basePath: `/u/${id}`, emptyText: '아직 올린 글이 없어요.',
      draftCount: ctx.user && ctx.user.id === info.user.id ? info.draft_count || 0 : 0,
    }),
  };
}

export async function postPage(ctx, id) {
  const { post, comments } = await api.get(`/api/posts/${id}`);
  const isDraft = post.status === 'draft';
  const user = ctx.user;
  const loginHref = `/login?next=${enc('/post/' + post.id)}`;

  // 좋아요
  const likeCount = h('b', {}, String(post.like_count));
  const likeBtn = h('button', { class: 'btn' + (post.liked ? ' btn-liked' : ''), type: 'button', 'aria-pressed': post.liked ? 'true' : 'false' },
    h('span', {}, post.liked ? '♥' : '♡'), ' 좋아요 ', likeCount);
  likeBtn.addEventListener('click', async () => {
    likeBtn.disabled = true;
    try {
      const r = await api.post(`/api/posts/${post.id}/like`);
      likeCount.textContent = String(r.like_count);
      likeBtn.classList.toggle('btn-liked', r.liked);
      likeBtn.setAttribute('aria-pressed', r.liked ? 'true' : 'false');
      likeBtn.firstChild.textContent = r.liked ? '♥' : '♡';
    } catch (err) {
      ctx.toast(err.message);
    } finally {
      likeBtn.disabled = false;
    }
  });

  const del = (label, msg, after) =>
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: async () => {
      if (!window.confirm(msg)) return;
      try {
        await api.del(`/api/posts/${post.id}`);
        ctx.navigate(after);
      } catch (err) {
        ctx.toast(err.message);
      }
    } }, label);

  const actions = isDraft
    ? h('section', { class: 'actions', 'aria-label': '초안 관리' }, h('a', { class: 'btn btn-primary', href: `/post/${post.id}/edit` }, '이어서 쓰기'), h('span', { class: 'spacer' }), del('삭제', '이 초안을 지울까요?', '/drafts'))
    : h('section', { class: 'actions', 'aria-label': '반응' },
        user ? likeBtn : [h('a', { class: 'btn', href: loginHref }, `♡ 좋아요 ${post.like_count}`), h('span', { class: 'muted small' }, '로그인하면 누를 수 있어요')],
        h('span', { class: 'spacer' }),
        post.can_edit ? h('a', { class: 'btn btn-ghost', href: `/post/${post.id}/edit` }, '수정') : null,
        post.can_delete ? del('삭제', '이 글을 지울까요? 댓글도 함께 사라져요.', '/') : null);

  // 댓글
  const list = h('ul', { class: 'comment-list' });
  const countEl = h('h2', {}, `댓글 ${comments.length}`);
  const emptyNote = h('p', { class: 'muted' }, '아직 댓글이 없어요.');
  let n = comments.length;
  const sync = () => {
    countEl.textContent = `댓글 ${n}`;
    emptyNote.hidden = n > 0;
    list.hidden = n === 0;
  };
  const commentItem = (c) => {
    const li = h('li', { class: 'comment', id: `c${c.id}` },
      h('div', { class: 'meta' }, authorLink(c.author), h('span', { class: 'dot' }, '·'), h('time', {}, fmtDateTime(c.created_at)), h('span', { class: 'spacer' }),
        c.can_delete ? h('button', { class: 'linkish small', type: 'button', onclick: async () => {
          if (!window.confirm('이 댓글을 지울까요?')) return;
          try {
            await api.del(`/api/comments/${c.id}`);
            li.remove();
            n -= 1;
            sync();
          } catch (err) {
            ctx.toast(err.message);
          }
        } }, '삭제') : null),
      c.content ? h('p', { class: 'comment-body' }, c.content) : null,
      c.gif ? h('img', { class: 'comment-gif', src: c.gif, alt: 'GIF', loading: 'lazy', referrerpolicy: 'no-referrer' }) : null);
    return li;
  };
  comments.forEach((c) => list.append(commentItem(c)));

  const errBox = h('div', {});
  let form;
  if (user) {
    const ta = h('textarea', { id: 'comment', rows: 3, maxlength: LIMITS.commentMax, placeholder: '댓글을 입력하세요' });
    const btn = h('button', { class: 'btn btn-primary', type: 'submit' }, '댓글 남기기');
    let pickedGif = null;
    const chosen = h('div', { class: 'gif-chosen', hidden: true });
    const showChosen = () => {
      chosen.replaceChildren();
      chosen.hidden = !pickedGif;
      if (pickedGif) {
        chosen.append(h('img', { src: pickedGif.preview, alt: '선택한 GIF', referrerpolicy: 'no-referrer' }),
          h('button', { type: 'button', class: 'linkish small', onclick: () => { pickedGif = null; showChosen(); } }, 'GIF 빼기'));
      }
    };
    const picker = gifPicker((url, preview) => { pickedGif = { url, preview }; showChosen(); });
    form = h('form', { class: 'comment-form', onsubmit: async (e) => {
      e.preventDefault();
      errBox.replaceChildren();
      btn.disabled = true;
      try {
        const text = ta.value.trim();
        const body = pickedGif ? (text ? text + '\n' : '') + `!gif(${pickedGif.url})` : ta.value;
        const r = await api.post(`/api/posts/${post.id}/comments`, { content: body });
        list.append(commentItem(r.comment));
        n += 1;
        sync();
        ta.value = '';
        pickedGif = null;
        showChosen();
      } catch (err) {
        errBox.replaceChildren(flash(err.message));
      } finally {
        btn.disabled = false;
      }
    } }, h('label', { class: 'sr-only', for: 'comment' }, '댓글'), ta, chosen, picker.panel,
      h('div', { class: 'row between' }, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => picker.toggle() }, 'GIF'), btn));
  } else {
    form = h('p', { class: 'login-hint' }, h('a', { href: loginHref }, '로그인'), '하면 댓글을 남길 수 있어요.');
  }
  sync();
  const commentsSection = isDraft ? null : h('section', { class: 'comments', id: 'comments' }, countEl, emptyNote, list, errBox, form);

  const body = h('div', {},
    isDraft ? h('p', { class: 'notice info' }, '초안이에요. 아직 다른 사람에게는 보이지 않아요.') : null,
    h('article', { class: 'post' },
      h('header', { class: 'post-head' },
        h('h1', {}, post.title || '(제목 없음)'),
        h('div', { class: 'meta' }, authorLink(post.author), h('span', { class: 'dot' }, '·'), h('time', {}, fmtDate(isDraft ? post.updated_at : post.created_at)),
          post.edited ? h('span', { class: 'muted' }, '(수정됨)') : null),
        isDraft ? null : tagLinks(post.tags)),
      rawProse(post.html)),
    actions, commentsSection);
  return { title: post.title || '초안', view: body, noindex: isDraft };
}

function rawProse(safeHtml) {
  const el = h('div', { class: 'prose' });
  rawHtml(el, safeHtml);
  return el;
}

export async function editorPage(ctx, id) {
  if (!ctx.user) return ctx.needLogin();
  let initial = { title: '', tags: '', content: '' };
  if (id) {
    const s = await api.get(`/api/posts/${id}/source`);
    initial = { id: s.id, title: s.title, content: s.content, tags: s.tags.join(', '), status: s.status };
  }
  const ed = editorView({ initial, navigate: ctx.navigate });
  return { title: ed.heading, view: ed.root, noindex: true, after: ed.focus };
}

export async function draftsPage(ctx) {
  if (!ctx.user) return ctx.needLogin();
  const { drafts } = await api.get('/api/drafts');
  const list = h('ul', { class: 'draft-list' });
  const view = h('div', {}, h('h1', { class: 'page-title' }, '내 초안'));
  const render = () => {
    view.replaceChildren(h('h1', { class: 'page-title' }, '내 초안'));
    if (!drafts.length) {
      view.append(birdEmpty('초안이 없어요', '글을 쓰다 멈추면 여기에 자동으로 저장돼요.', h('a', { class: 'btn btn-primary', href: '/write' }, '글쓰기')));
      return;
    }
    list.replaceChildren(...drafts.map((d) =>
      h('li', {},
        h('a', { class: 'draft-title', href: `/post/${d.id}/edit` }, d.title || '(제목 없음)'),
        d.excerpt ? h('p', { class: 'excerpt' }, d.excerpt) : null,
        h('div', { class: 'meta' }, h('span', {}, `마지막 저장 ${fmtDateTime(d.updated_at)}`), h('span', { class: 'spacer' }),
          h('button', { class: 'linkish small', type: 'button', onclick: async () => {
            if (!window.confirm('이 초안을 지울까요?')) return;
            try {
              await api.del(`/api/posts/${d.id}`);
              drafts.splice(drafts.indexOf(d), 1);
              render();
            } catch (err) {
              ctx.toast(err.message);
            }
          } }, '삭제')))));
    view.append(list);
  };
  render();
  return { title: '내 초안', view, noindex: true };
}

export async function authPage(ctx, mode) {
  const signup = mode === 'signup';
  const next = ctx.query.get('next');
  const safeNext = next && /^\/(?![/\\])/.test(next) ? next : '/';
  const errBox = h('div', {});
  const f = (id, label, props) => [h('label', { for: id }, label), h('input', { id, ...props })];
  const username = f('username', '아이디', { type: 'text', autocomplete: 'username', required: true, ...(signup ? { pattern: '[A-Za-z0-9_]{3,20}', title: '영문, 숫자, 밑줄(_) 3~20자' } : {}) });
  const nickname = signup ? f('nickname', '닉네임', { type: 'text', maxlength: LIMITS.nicknameMax, required: true }) : null;
  const pw = f('password', '비밀번호', { type: 'password', autocomplete: signup ? 'new-password' : 'current-password', minlength: signup ? LIMITS.passwordMin : 1, maxlength: LIMITS.passwordMax, required: true });
  const pw2 = signup ? f('password2', '비밀번호 확인', { type: 'password', autocomplete: 'new-password', maxlength: LIMITS.passwordMax, required: true }) : null;
  const val = (pair) => pair[1].value;
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, signup ? '가입하기' : '로그인');

  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    errBox.replaceChildren();
    if (signup && val(pw) !== val(pw2)) {
      errBox.replaceChildren(flash('비밀번호 확인이 서로 달라요.'));
      return;
    }
    btn.disabled = true;
    try {
      const body = { username: val(username), password: val(pw) };
      if (signup) body.nickname = val(nickname);
      const r = await api.post(signup ? '/api/signup' : '/api/login', body);
      token.set(r.token);
      await ctx.refreshUser();
      ctx.navigate(safeNext);
    } catch (err) {
      errBox.replaceChildren(flash(err.message));
      btn.disabled = false;
    }
  } },
  username, signup ? h('p', { class: 'hint' }, '영문, 숫자, 밑줄(_) 3~20자') : null,
  nickname, signup ? h('p', { class: 'hint' }, `글과 댓글에 표시되는 이름이에요 (${LIMITS.nicknameMin}~${LIMITS.nicknameMax}자)`) : null,
  pw, signup ? h('p', { class: 'hint' }, `${LIMITS.passwordMin}자 이상`) : null,
  pw2, btn);

  const other = signup ? ['이미 계정이 있나요? ', '로그인', '/login'] : ['처음이신가요? ', '가입하기', '/signup'];
  const view = h('div', { class: 'auth' },
    h('h1', {}, signup ? '가입' : '로그인'),
    h('p', { class: 'muted' }, signup ? '아이디와 비밀번호만 있으면 돼요.' : '글쓰기, 좋아요, 댓글은 로그인해야 쓸 수 있어요.'),
    errBox, form,
    h('p', { class: 'switch' }, other[0], h('a', { href: other[2] + (safeNext !== '/' ? `?next=${enc(safeNext)}` : '') }, other[1])));
  return { title: signup ? '가입하기' : '로그인', view, noindex: true, after: () => username[1].focus() };
}

export async function adminPage(ctx) {
  if (!ctx.user || ctx.user.role !== 'admin') return notFoundPage();
  const { users } = await api.get('/api/admin/users');
  const tbody = h('tbody');
  const render = () =>
    tbody.replaceChildren(...users.map((u) =>
      h('tr', {},
        h('td', {}, h('a', { href: `/u/${u.id}` }, u.nickname), u.role === 'admin' ? h('span', { class: 'badge' }, '운영자') : null),
        h('td', {}, u.username), h('td', {}, String(u.post_count)), h('td', {}, fmtDate(u.created_at)),
        h('td', {}, u.status === 'banned' ? '차단됨' : '정상'),
        h('td', {}, u.role === 'admin' ? null : h('button', { class: 'linkish small', type: 'button', onclick: async () => {
          const banned = u.status === 'banned';
          if (!window.confirm(banned ? '차단을 풀까요?' : '이 회원을 차단할까요? 로그인과 글쓰기가 막혀요.')) return;
          try {
            await api.post(`/api/admin/users/${u.id}/${banned ? 'unban' : 'ban'}`);
            u.status = banned ? 'active' : 'banned';
            render();
          } catch (err) {
            ctx.toast(err.message);
          }
        } }, u.status === 'banned' ? '차단 해제' : '차단')))));
  render();
  const view = h('div', {}, h('h1', { class: 'page-title' }, '관리'),
    h('p', { class: 'muted' }, `회원 ${users.length}명. 글과 댓글은 해당 글 화면에서 바로 지울 수 있어요.`),
    h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, ['닉네임', '아이디', '글', '가입일', '상태', ''].map((t) => h('th', {}, t)))), tbody)));
  return { title: '관리', view, noindex: true };
}

export function errorView(title, message, withLogin) {
  return h('div', { class: 'empty' }, h('img', { src: '/assets/logo.svg', alt: '', width: 72, height: 63 }), h('h2', {}, title), h('p', {}, message),
    h('a', { class: 'btn', href: '/' }, '처음으로'), withLogin ? ' ' : null, withLogin ? h('a', { class: 'btn btn-primary', href: withLogin }, '로그인') : null);
}

export function notFoundPage() {
  return { title: '찾을 수 없어요', view: errorView('찾을 수 없어요', '주소가 잘못되었거나 지워진 글이에요.'), noindex: true };
}

export async function settingsPage(ctx) {
  if (!ctx.user) return ctx.needLogin();
  const u = ctx.user;
  const errBox = h('div', {});
  const pw = h('input', { id: 'del-password', type: 'password', autocomplete: 'current-password', maxlength: LIMITS.passwordMax, required: true });
  const sure = h('input', { id: 'del-sure', type: 'checkbox', required: true });
  const btn = h('button', { class: 'btn btn-danger', type: 'submit' }, '회원 탈퇴');
  const form = h('form', { class: 'form', onsubmit: async (e) => {
    e.preventDefault();
    errBox.replaceChildren();
    if (!window.confirm('정말 탈퇴할까요? 쓴 글과 댓글이 모두 지워지고 되돌릴 수 없어요.')) return;
    btn.disabled = true;
    try {
      await api.del_('/api/me', { password: pw.value });
      token.set(null);
      await ctx.refreshUser();
      ctx.navigate('/');
    } catch (err) {
      errBox.replaceChildren(flash(err.message));
      btn.disabled = false;
    }
  } },
  h('label', { for: 'del-password' }, '비밀번호 확인'), pw,
  h('label', { class: 'check', for: 'del-sure' }, sure, ' 내가 쓴 글, 댓글, 좋아요가 모두 지워지고 되돌릴 수 없다는 것을 알아요.'),
  btn);
  const view = h('div', {},
    h('h1', { class: 'page-title' }, '내 계정'),
    h('dl', { class: 'account' },
      h('dt', {}, '아이디'), h('dd', {}, u.username),
      h('dt', {}, '닉네임'), h('dd', {}, u.nickname, u.role === 'admin' ? h('span', { class: 'badge' }, '운영자') : null)),
    h('p', {}, h('a', { href: `/u/${u.id}` }, '내가 쓴 글 보기'), ' · ', h('a', { href: '/drafts' }, '내 초안')),
    h('section', { class: 'danger-zone' },
      h('h2', {}, '회원 탈퇴'),
      h('p', { class: 'muted' }, '탈퇴하면 내 글, 댓글, 좋아요가 모두 삭제돼요. 같은 아이디로 다시 가입할 수는 있지만 지워진 글은 되돌릴 수 없어요.'),
      errBox, form));
  return { title: '내 계정', view, noindex: true };
}

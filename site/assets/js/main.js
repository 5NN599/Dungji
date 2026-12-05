import { h, clear, append } from './dom.js';
import { api, token } from './api.js';
import { SITE_NAME, SITE_TAGLINE } from './config.js';
import * as pages from './pages.js';

const app = document.getElementById('app');
const nav = document.getElementById('nav');
let user = null;
let seq = 0; // 늦게 도착한 응답이 화면을 덮어쓰지 않게 하는 번호

// 한 줄 알림 (좋아요/삭제 실패 같은 것)
let toastEl = null;
function toast(msg) {
  if (!toastEl) {
    toastEl = h('p', { class: 'notice error', role: 'alert' });
    app.prepend(toastEl);
  }
  toastEl.textContent = msg;
}

async function refreshUser() {
  user = null;
  if (token.get()) {
    try {
      user = (await api.get('/api/me')).user;
    } catch {
      token.set(null);
    }
  }
  renderNav();
}

function renderNav() {
  clear(nav);
  if (user) {
    append(nav, [
      h('a', { class: 'btn btn-primary btn-sm', href: '/write' }, '글쓰기'),
      h('a', { class: 'nav-link', href: `/u/${user.id}` }, user.nickname),
      user.role === 'admin' ? h('a', { class: 'nav-link', href: '/admin' }, '관리') : null,
      h('a', { class: 'nav-link', href: '/settings' }, '설정'),
      h('button', { class: 'nav-link linkish', type: 'button', onclick: logout }, '로그아웃'),
    ]);
  } else {
    const next = location.pathname !== '/' && !/^\/(login|signup)/.test(location.pathname) ? `?next=${encodeURIComponent(location.pathname)}` : '';
    nav.append(h('a', { class: 'nav-link', href: '/login' + next }, '로그인'), h('a', { class: 'btn btn-primary btn-sm', href: '/signup' }, '가입하기'));
  }
}

async function logout() {
  try {
    await api.post('/api/logout');
  } catch {}
  token.set(null);
  user = null;
  navigate('/');
}

function navigate(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  return render();
}

const routes = [
  [/^\/$/, (c) => pages.home(c)],
  [/^\/tag\/([^/]+)$/, (c, m) => pages.tagPage(c, decodeURIComponent(m[1]))],
  [/^\/u\/(\d+)$/, (c, m) => pages.userPage(c, m[1])],
  [/^\/post\/(\d+)$/, (c, m) => pages.postPage(c, m[1])],
  [/^\/post\/(\d+)\/edit$/, (c, m) => pages.editorPage(c, m[1])],
  [/^\/write$/, (c) => pages.editorPage(c, null)],
  [/^\/drafts$/, (c) => pages.draftsPage(c)],
  [/^\/login$/, (c) => pages.authPage(c, 'login')],
  [/^\/signup$/, (c) => pages.authPage(c, 'signup')],
  [/^\/admin$/, (c) => pages.adminPage(c)],
  [/^\/settings$/, (c) => pages.settingsPage(c)],
];

function setHead(title, noindex) {
  document.title = title ? `${title} · ${SITE_NAME}` : `${SITE_NAME} — ${SITE_TAGLINE}`;
  let robots = document.querySelector('meta[name="robots"]');
  if (noindex) {
    if (!robots) {
      robots = h('meta', { name: 'robots' });
      document.head.append(robots);
    }
    robots.setAttribute('content', 'noindex');
  } else if (robots) robots.remove();
}

async function render() {
  const my = ++seq;
  toastEl = null;
  const url = new URL(location.href);
  let path = url.pathname.replace(/\/+$/, '') || '/';
  try {
    decodeURIComponent(path);
  } catch {
    path = '/__bad';
  }

  const ctx = {
    get user() { return user; },
    query: url.searchParams,
    navigate: (p) => navigate(p),
    toast,
    refreshUser,
    needLogin: () => {
      navigate(`/login?next=${encodeURIComponent(path)}`, true);
      return null;
    },
  };

  renderNav();
  let result = null;
  try {
    const hit = routes.find(([re]) => re.test(path));
    result = hit ? await hit[1](ctx, hit[0].exec(path)) : pages.notFoundPage();
  } catch (err) {
    if (my !== seq) return;
    if (err.status === 404) result = pages.notFoundPage();
    else if (err.status === 401) result = { title: '로그인이 필요해요', view: pages.errorView('로그인이 필요해요', '로그인한 뒤에 볼 수 있어요.', '/login?next=' + encodeURIComponent(path)), noindex: true };
    else result = { title: '문제가 생겼어요', view: pages.errorView('문제가 생겼어요', err.message || '잠시 후에 다시 시도해 주세요.'), noindex: true };
  }
  if (my !== seq || !result) return;
  clear(app);
  app.append(result.view);
  setHead(result.title, result.noindex);
  window.scrollTo(0, 0);
  if (result.after) result.after();
}

// 사이트 안 링크는 새로고침 없이 이동
document.addEventListener('click', (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest('a[href]');
  if (!a || a.target === '_blank' || a.origin !== location.origin) return;
  if (a.pathname.startsWith('/assets/')) return;
  e.preventDefault();
  navigate(a.pathname + a.search);
});
window.addEventListener('popstate', render);

document.getElementById('rss-link').href = api.rssUrl();
await refreshUser();
await render();

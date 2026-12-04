import { h, rawHtml, clear } from './dom.js';
import { api, ApiError } from './api.js';
import { LIMITS } from './config.js';

const TOOLS = [
  ['bold', '굵게 (Ctrl+B)', () => h('b', {}, 'B')],
  ['italic', '기울임 (Ctrl+I)', () => h('i', {}, 'I')],
  ['heading', '제목', () => '제목'],
  ['link', '링크 (Ctrl+K)', () => '링크'],
  ['ul', '목록', () => '목록'],
  ['quote', '인용', () => '인용'],
  ['gif', 'GIF 넣기', () => 'GIF'],
];

// 글쓰기 화면. initial = {id, title, tags, content, status} (새 글이면 id 없음)
export function editorView({ initial, navigate }) {
  const isEdit = Boolean(initial.id);
  const isDraft = !isEdit || initial.status === 'draft';
  let postId = initial.id || null;

  const title = h('input', { id: 'title', type: 'text', maxlength: LIMITS.titleMax, value: initial.title || '', autocomplete: 'off' });
  const tags = h('input', { id: 'tags', type: 'text', placeholder: '쉼표로 구분 (예: 일상, 여행)', autocomplete: 'off', value: initial.tags || '' });
  const content = h('textarea', { id: 'content', rows: 16, maxlength: LIMITS.contentMax });
  content.value = initial.content || '';
  const previewBox = h('div', { id: 'preview', class: 'prose preview', hidden: true });
  const status = h('span', { class: 'muted small', role: 'status' }, isDraft ? '쓰는 동안 자동으로 임시저장돼요.' : '');
  const counter = h('span', {}, '0');
  const errorBox = h('p', { class: 'notice error', role: 'alert', hidden: true });
  const restore = h('div', { class: 'notice info restore', hidden: true });

  const showError = (msg) => {
    errorBox.textContent = msg || '';
    errorBox.hidden = !msg;
  };
  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle('error-text', isError);
  };
  const fire = () => content.dispatchEvent(new Event('input', { bubbles: true }));
  const snapshot = () => JSON.stringify([title.value, tags.value, content.value]);

  // ---------- 글자 수 ----------
  const updateCount = () => {
    counter.textContent = [...content.value].length.toLocaleString('ko-KR');
  };
  content.addEventListener('input', updateCount);
  updateCount();

  // ---------- 서식 툴바 ----------
  function wrap(before, after, placeholder) {
    const s = content.selectionStart;
    const e = content.selectionEnd;
    const selected = content.value.slice(s, e) || placeholder;
    content.setRangeText(before + selected + after, s, e, 'end');
    content.setSelectionRange(s + before.length, s + before.length + selected.length);
    content.focus();
    fire();
  }
  function prefixLines(fn) {
    const v = content.value;
    const s = content.selectionStart;
    const e = content.selectionEnd;
    const ls = s === 0 ? 0 : v.lastIndexOf('\n', s - 1) + 1;
    let le = v.indexOf('\n', e);
    if (le === -1) le = v.length;
    const block = v.slice(ls, le).split('\n').map(fn).join('\n');
    content.setRangeText(block, ls, le, 'select');
    content.focus();
    fire();
  }
  const toggleLine = (re, prefix) => (line) => (re.test(line) ? line.replace(re, '') : prefix + line);
  const actions = {
    bold: () => wrap('**', '**', '굵게'),
    italic: () => wrap('*', '*', '기울임'),
    link: () => wrap('[', '](https://)', '링크 글자'),
    heading: () => prefixLines(toggleLine(/^#{1,3}\s/, '# ')),
    ul: () => prefixLines(toggleLine(/^[-*]\s/, '- ')),
    quote: () => prefixLines(toggleLine(/^>\s?/, '> ')),
    gif: () => toggleGifPanel(),
  };

  // ---------- GIF 고르기 (Klipy, 검색은 Worker 가 대신 해요) ----------
  const gifInput = h('input', { type: 'search', placeholder: 'GIF 검색 (비워 두면 인기 GIF)', 'aria-label': 'GIF 검색', maxlength: 50 });
  const gifGrid = h('div', { class: 'gif-grid' });
  const gifNote = h('p', { class: 'muted small', role: 'status' });
  const gifMore = h('button', { type: 'button', class: 'btn btn-sm', hidden: true }, '더 보기');
  const gifPanel = h('div', { class: 'gif-panel', hidden: true },
    h('div', { class: 'row' }, gifInput, h('button', { type: 'button', class: 'linkish small', onclick: () => toggleGifPanel(false) }, '닫기')),
    gifNote, gifGrid, gifMore,
    h('p', { class: 'hint' }, 'Powered by KLIPY'));
  let gifQuery = null;
  let gifPage = 1;
  let gifTimer = null;
  let gifSeq = 0;

  function insertGif(url) {
    const s = content.selectionStart;
    const e = content.selectionEnd;
    const before = content.value.slice(0, s);
    const lead = before === '' || before.endsWith('\n') ? '' : '\n';
    content.setRangeText(`${lead}!gif(${url})\n`, s, e, 'end');
    content.focus();
    fire();
    toggleGifPanel(false);
  }

  async function loadGifs(q, page) {
    const my = ++gifSeq;
    gifNote.textContent = '불러오는 중…';
    gifMore.hidden = true;
    try {
      const r = await api.get(`/api/gifs?page=${page}&q=${encodeURIComponent(q)}`);
      if (my !== gifSeq) return;
      if (page === 1) clear(gifGrid);
      for (const g of r.gifs) {
        gifGrid.append(h('button', { type: 'button', class: 'gif-item', title: g.title || 'GIF', onclick: () => insertGif(g.url) },
          h('img', { src: g.preview, alt: g.title || 'GIF', loading: 'lazy', referrerpolicy: 'no-referrer' })));
      }
      gifNote.textContent = gifGrid.children.length ? '' : '검색 결과가 없어요.';
      gifMore.hidden = !r.hasNext;
      gifQuery = q;
      gifPage = page;
    } catch (err) {
      if (my === gifSeq) gifNote.textContent = err.message;
    }
  }
  gifInput.addEventListener('input', () => {
    clearTimeout(gifTimer);
    gifTimer = setTimeout(() => loadGifs(gifInput.value.trim(), 1), 450);
  });
  gifMore.addEventListener('click', () => loadGifs(gifQuery, gifPage + 1));
  function toggleGifPanel(force) {
    const open = force === undefined ? gifPanel.hidden : force;
    gifPanel.hidden = !open;
    if (open) {
      gifInput.focus();
      if (gifQuery === null) loadGifs('', 1);
    }
  }

  const toolbar = h(
    'div',
    { class: 'toolbar', id: 'toolbar', role: 'toolbar', 'aria-label': '서식' },
    TOOLS.map(([id, label, text]) => h('button', { type: 'button', title: label, 'aria-label': label, onclick: actions[id] }, text())),
  );
  content.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const name = { b: 'bold', i: 'italic', k: 'link' }[e.key.toLowerCase()];
    if (name) {
      e.preventDefault();
      actions[name]();
    }
  });

  // ---------- 미리보기 (서버가 안전하게 변환한 HTML) ----------
  let previewing = false;
  const toggle = h('button', { type: 'button', class: 'linkish small', id: 'preview-toggle' }, '미리보기');
  toggle.addEventListener('click', async () => {
    if (previewing) {
      previewing = false;
      previewBox.hidden = true;
      content.hidden = false;
      toolbar.hidden = false;
      toggle.textContent = '미리보기';
      return;
    }
    toggle.disabled = true;
    try {
      const { html } = await api.post('/api/preview', { content: content.value });
      clear(previewBox);
      if (html) rawHtml(previewBox, html);
      else previewBox.append(h('p', { class: 'muted' }, '미리 볼 내용이 없어요.'));
      previewBox.hidden = false;
      content.hidden = true;
      toolbar.hidden = true;
      gifPanel.hidden = true;
      previewing = true;
      toggle.textContent = '다시 쓰기';
    } catch (err) {
      toggle.textContent = '미리보기 실패 — 다시 시도';
    } finally {
      toggle.disabled = false;
    }
  });

  // ---------- 자동 임시저장 ----------
  let timer = null;
  let saving = null;
  let lastSent = snapshot();
  const clock = (unix) => new Date(unix * 1000).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  const payload = (publish) => ({
    id: postId || undefined,
    title: title.value,
    tags: tags.value,
    content: content.value,
    publish,
  });

  async function autosave() {
    if (saving) {
      schedule();
      return;
    }
    const snap = snapshot();
    if (snap === lastSent) return;
    if (!title.value.trim() && !content.value.trim()) return;
    saving = (async () => {
      try {
        const data = await api.post('/api/posts', payload(false));
        if (!postId) {
          postId = data.id;
          history.replaceState(null, '', `/post/${postId}/edit`);
        }
        lastSent = snap;
        setStatus(`임시저장됨 ${clock(data.savedAt)}`);
      } catch (err) {
        setStatus(`임시저장 실패: ${err.message}`, true);
      } finally {
        saving = null;
      }
    })();
    await saving;
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(autosave, 2500);
  }

  // 이미 올린 글 수정은 이 브라우저에만 임시 보관 (공개 글을 건드리지 않도록)
  const key = 'dungji:post-' + (postId || 'new');
  const initialSnap = snapshot();
  let localTimer = null;
  const localRead = () => {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  };
  const localDrop = () => {
    try {
      localStorage.removeItem(key);
    } catch {}
  };

  if (isDraft) {
    [title, tags, content].forEach((el) => el.addEventListener('input', schedule));
  } else {
    const stored = localRead();
    if (stored && Array.isArray(stored.v) && JSON.stringify(stored.v) !== initialSnap) {
      restore.hidden = false;
      restore.append(
        '저장하지 않은 수정 내용이 남아 있어요. ',
        h('button', { type: 'button', class: 'linkish', onclick: () => {
          [title.value, tags.value, content.value] = stored.v;
          updateCount();
          restore.hidden = true;
        } }, '불러오기'),
        ' ',
        h('button', { type: 'button', class: 'linkish', onclick: () => {
          localDrop();
          restore.hidden = true;
        } }, '버리기'),
      );
    }
    [title, tags, content].forEach((el) =>
      el.addEventListener('input', () => {
        clearTimeout(localTimer);
        localTimer = setTimeout(() => {
          try {
            if (snapshot() === initialSnap) localDrop();
            else localStorage.setItem(key, JSON.stringify({ v: [title.value, tags.value, content.value], t: Date.now() }));
            setStatus('이 브라우저에 임시 보관 중이에요.');
          } catch {}
        }, 600);
      }),
    );
  }

  // ---------- 올리기 / 저장 ----------
  const buttons = [];
  async function submit(publish) {
    showError('');
    clearTimeout(timer);
    clearTimeout(localTimer);
    buttons.forEach((b) => (b.disabled = true));
    try {
      if (saving) await saving; // 진행 중인 임시저장이 끝나야 초안이 두 개 생기지 않아요
      const data = await api.post('/api/posts', payload(publish));
      localDrop();
      lastSent = snapshot();
      if (publish || !isDraft) navigate(`/post/${data.id}`);
      else {
        postId = data.id;
        setStatus(`임시저장됨 ${clock(data.savedAt)}`);
        navigate('/drafts');
      }
    } catch (err) {
      showError(err.message);
      buttons.forEach((b) => (b.disabled = false));
    }
  }

  const cancelHref = !isEdit ? '/' : isDraft ? '/drafts' : `/post/${initial.id}`;
  const cancel = h('a', { class: 'btn btn-ghost', href: cancelHref }, '취소');
  const draftBtn = isDraft ? h('button', { class: 'btn', type: 'button', onclick: () => submit(false) }, '임시저장') : null;
  const publishBtn = h('button', { class: 'btn btn-primary', type: 'button', onclick: () => submit(true) }, isDraft ? '올리기' : '저장하기');
  buttons.push(draftBtn, publishBtn);
  buttons.splice(0, buttons.length, ...buttons.filter(Boolean));

  const heading = !isEdit ? '새 글 쓰기' : isDraft ? '초안 이어 쓰기' : '글 수정하기';
  const root = h(
    'div',
    {},
    h('h1', { class: 'page-title' }, heading),
    errorBox,
    h(
      'form',
      { class: 'form editor', onsubmit: (e) => e.preventDefault() },
      restore,
      h('label', { for: 'title' }, '제목'),
      title,
      h('label', { for: 'tags' }, '태그'),
      tags,
      h('p', { class: 'hint' }, `최대 ${LIMITS.tagsPerPost}개, 글자·숫자·밑줄·하이픈만 쓸 수 있어요.`),
      h('div', { class: 'row between' }, h('label', { for: 'content' }, '내용'), toggle),
      toolbar,
      gifPanel,
      content,
      previewBox,
      h('p', { class: 'hint' }, '마크다운으로 써도 돼요: ',
        h('code', {}, '# 제목'), ' ', h('code', {}, '**굵게**'), ' ', h('code', {}, '*기울임*'), ' ',
        h('code', {}, '[링크](https://…)'), ' ', h('code', {}, '- 목록'), ' ', h('code', {}, '> 인용'), ' ', h('code', {}, '!gif(주소)'), ' (GIF 버튼으로 넣어요)'),
      h('div', { class: 'editor-foot' }, status, h('span', { class: 'muted small' }, counter, ` / ${LIMITS.contentMax.toLocaleString('ko-KR')}`)),
      h('div', { class: 'row end' }, cancel, draftBtn, publishBtn),
    ),
  );
  return { heading, root, focus: () => title.focus() };
}

export { ApiError };

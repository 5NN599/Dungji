import { h, clear } from './dom.js';
import { api } from './api.js';

// GIF 고르기 창 (Klipy 검색은 Worker 가 대신 해요). 하나 고르면 onPick(주소) 를 부르고 닫혀요.
export function gifPicker(onPick) {
  const input = h('input', { type: 'search', placeholder: 'GIF 검색 (비워 두면 인기 GIF)', 'aria-label': 'GIF 검색', maxlength: 50 });
  const grid = h('div', { class: 'gif-grid' });
  const note = h('p', { class: 'muted small', role: 'status' });
  const more = h('button', { type: 'button', class: 'btn btn-sm', hidden: true }, '더 보기');
  const panel = h('div', { class: 'gif-panel', hidden: true },
    h('div', { class: 'row' }, input, h('button', { type: 'button', class: 'linkish small', onclick: () => toggle(false) }, '닫기')),
    note, grid, more,
    h('p', { class: 'hint' }, 'Powered by KLIPY'));
  let query = null;
  let page = 1;
  let timer = null;
  let seq = 0;

  async function load(q, n) {
    const my = ++seq;
    note.textContent = '불러오는 중…';
    more.hidden = true;
    try {
      const r = await api.get(`/api/gifs?page=${n}&q=${encodeURIComponent(q)}`);
      if (my !== seq) return;
      if (n === 1) clear(grid);
      for (const g of r.gifs) {
        grid.append(h('button', { type: 'button', class: 'gif-item', title: g.title || 'GIF', onclick: () => { toggle(false); onPick(g.url, g.preview); } },
          h('img', { src: g.preview, alt: g.title || 'GIF', loading: 'lazy', referrerpolicy: 'no-referrer' })));
      }
      note.textContent = grid.children.length ? '' : '검색 결과가 없어요.';
      more.hidden = !r.hasNext;
      query = q;
      page = n;
    } catch (err) {
      if (my === seq) note.textContent = err.message;
    }
  }
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => load(input.value.trim(), 1), 450);
  });
  more.addEventListener('click', () => load(query, page + 1));

  function toggle(force) {
    const open = force === undefined ? panel.hidden : force;
    panel.hidden = !open;
    if (open) {
      input.focus();
      if (query === null) load('', 1);
    }
  }
  return { panel, toggle };
}

// 화면은 전부 이 함수로 만들어요. 글자는 항상 textContent(텍스트 노드)로만 들어가서
// 사용자가 쓴 내용이 HTML 로 해석될 일이 없어요.
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el) {
  el.replaceChildren();
}

// 서버가 모든 HTML 을 이스케이프하고 허용한 문법만 변환해서 돌려준 결과를 넣는 유일한 곳이에요.
export function rawHtml(el, safeHtml) {
  el.innerHTML = safeHtml;
}

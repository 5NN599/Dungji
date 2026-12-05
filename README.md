# 둥지 🐦

글을 읽고 쓰는 작은 커뮤니티. 방문자는 읽기만, 글쓰기·좋아요·댓글은 로그인(아이디+비밀번호)해야 해요.

```
브라우저 ──▶ https://dungji.kro.kr         (GitHub Pages · site/ 정적 파일)
   └──────▶ https://dungji-api.○○.workers.dev  (Cloudflare Worker · worker/)  ──▶ D1(SQLite)
```

## 폴더
- `site/` — 화면(정적 SPA). GitHub Pages 로 올라가요.
- `worker/` — API(JSON) + D1 마이그레이션.
- `test/` — 자동 테스트 (`npm test`, Node 22+).
- `.github/workflows/` — push 하면 자동 배포.

## 처음 한 번만 하는 설정

### 1. API (Cloudflare)
```bash
cd worker
npm install
npx wrangler login
npx wrangler d1 create dungji-db      # 출력된 database_id 를 worker/wrangler.toml 에 붙여 넣기
npx wrangler d1 migrations apply dungji-db --remote
npx wrangler deploy                   # 끝나면 https://dungji-api.<계정>.workers.dev 주소가 나와요
```

### 2. 화면이 API 를 찾게 하기
`site/assets/js/config.js` 의 `API_BASE` 를 위에서 나온 Worker 주소로 바꿔요(끝에 `/` 없이).
Worker 주소를 workers.dev 가 아닌 다른 도메인으로 쓴다면 `site/index.html`(과 `404.html`) CSP 의 `connect-src` 에도 그 주소를 추가해야 해요.

### 3. GitHub Pages + 도메인
1. 이 폴더를 GitHub 저장소에 올리기(`main` 브랜치).
2. 저장소 **Settings → Pages → Source: GitHub Actions**.
3. `site/CNAME` 에 `dungji.kro.kr` 이 이미 들어 있어요. Pages 설정의 Custom domain 도 `dungji.kro.kr`, **Enforce HTTPS** 체크.
4. kro.kr 관리 페이지에서 `dungji.kro.kr` 의 **CNAME 을 `<깃허브아이디>.github.io`** 로 지정.
5. `Worker` 의 `ALLOWED_ORIGINS`(wrangler.toml) 가 `https://dungji.kro.kr` 인지 확인.

### 4. 자동 배포
Cloudflare 대시보드에서 이 GitHub 저장소를 연결해 두면(Workers & Pages → Create → From Git repository, Root directory `worker`, Deploy command `npx wrangler d1 migrations apply dungji-db --remote && npx wrangler deploy`) `worker/` 를 고쳐 push 할 때마다 API 가 자동 배포돼요. 사이트(`site/`)는 `.github/workflows/pages.yml` 이 배포해요.

### 5. GIF 검색 (Klipy)
Tenor API 는 2026-06-30 에 종료돼서 새 키를 받을 수 없어요. 대신 [Klipy](https://partner.klipy.com) 를 써요.
1. partner.klipy.com 에서 가입하고 API 키 발급(테스트 키는 무료, 분당 100회 제한).
2. 키는 **비밀값**으로: `cd worker && npx wrangler secret put KLIPY_API_KEY` (코드나 GitHub 에 올리지 마세요. 키가 주소에 들어가는 방식이라 브라우저에서 부르면 노출돼요 → 그래서 Worker 가 대신 불러요).
3. 로컬에서는 `worker/.dev.vars` 에 `KLIPY_API_KEY=...` 한 줄.
4. **꼭 확인**: 글쓰기에서 GIF 를 검색했는데 결과가 비어 있으면, Klipy 가 GIF 파일을 내려주는 도메인이 `worker/src/config.js` 의 `GIF_HOSTS`(기본 klipy.com / klipy.co)와 다른 것이에요. 실제 주소의 도메인을 `GIF_HOSTS` 와 `site/index.html`·`404.html` CSP 의 `img-src` 에 같이 추가하세요. (Klipy 문서 페이지를 코드로 읽지 못해서 응답 모양은 두 가지 형태를 모두 처리하게 만들었지만, 실제 키로는 아직 시험하지 못했어요.)
- 글 안에는 한 줄에 `!gif(주소)` 로 저장돼요. 허용된 도메인의 https 주소만 그림이 되고, 그 외에는 그냥 글자로 보여요.

### 6. 운영자(관리자) 만들기
먼저 사이트에서 가입한 뒤:
```bash
cd worker
npx wrangler d1 execute dungji-db --remote --command "UPDATE users SET role='admin' WHERE username='내아이디'"
```

## 내 컴퓨터에서 돌려 보기
```bash
cd worker && cp .dev.vars.example .dev.vars && npx wrangler d1 migrations apply dungji-db --local && npx wrangler dev --port 8788
# 다른 터미널
cd site && python3 -m http.server 8080   # config.js 의 API_BASE 를 http://localhost:8788 로 잠깐 바꿔서
```
> `python -m http.server` 는 `/post/1` 같은 주소를 새로고침하면 404 가 나요(GitHub Pages 는 `404.html` 로 처리해서 괜찮아요).

## 알아 둘 점
- **로그인 방식**: 로그인하면 Worker 가 임의의 토큰을 주고, 브라우저가 `Authorization: Bearer` 로 보내요(쿠키 아님 → CSRF 위험 없음). DB 에는 토큰의 해시만 저장돼요.
- **비밀번호 해시(PBKDF2)**: 기본 반복 100000회(Workers 최대치). 무료 플랜에서 가입/로그인이 `1102` 오류(CPU 시간 초과)로 실패하면 `wrangler.toml` 의 `PBKDF2_ITERATIONS` 를 `50000` 정도로 낮추거나 유료 플랜을 쓰세요. 이미 만든 계정은 저장된 반복 횟수로 계속 확인돼요.
- **SEO/링크 미리보기**: 화면이 정적 SPA 라서 검색엔진·카톡/디스코드 링크 미리보기에 글 제목이 잘 안 나올 수 있어요(RSS 는 `API 주소/rss.xml`).
- **404.html = index.html**: 글 주소를 새로고침해도 열리도록 두 파일을 똑같이 유지해야 해요(테스트가 검사해요). `index.html` 을 고치면 `cp site/index.html site/404.html`.
- **비밀번호 찾기는 없어요**(v1). 필요하면 이메일 인증을 추가해야 해요.

## 보안 규칙 (`npm test` 가 자동 검사)
- **SQL 인젝션**: 모든 쿼리는 "고정 문장 + `?` + `.bind()`". `.prepare()` 안에 `${}`·문자열 이어붙이기 금지, 변수를 넘길 땐 `SQL_` 로 시작하는 상수만, `.exec()` 금지.
- **XSS**: 서버가 모든 HTML 을 먼저 이스케이프한 뒤 제한된 마크다운(이미지 없음)만 변환. 화면 코드는 `textContent` 로만 글자를 넣고, `innerHTML` 은 `dom.js` 의 `rawHtml()` 한 곳(글 본문·미리보기)에서만 써요. CSP 로 인라인 스크립트도 막아요.
- CORS 는 `ALLOWED_ORIGINS` 에 적은 주소만 허용. 가입/로그인/글/댓글에 횟수 제한이 있어요.

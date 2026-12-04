// 사이트 설정 — 이름이나 제한을 바꾸고 싶으면 여기만 고치면 됩니다.
export const SITE_NAME = '둥지';
export const SITE_TAGLINE = '글을 읽고 쓰는 곳';

export const PAGE_SIZE = 10;

export const LIMITS = {
  titleMax: 100,
  contentMax: 20000,
  commentMax: 1000,
  nicknameMin: 2,
  nicknameMax: 16,
  passwordMin: 8,
  passwordMax: 100,
  tagsPerPost: 5,
  tagMax: 20,
  draftsMax: 20, // 한 사람이 가질 수 있는 초안 수
};

// 도배 방지: [허용 횟수, 시간(초)]
export const RATE = {
  signup: [5, 3600], // IP당 1시간에 5번
  login: [10, 600], // IP당 10분에 10번
  post: [10, 3600], // 회원당 1시간에 글 10개
  comment: [30, 3600], // 회원당 1시간에 댓글 30개
  autosave: [400, 3600], // 회원당 1시간에 초안 저장 400번
  gif: [120, 600], // 회원당 10분에 GIF 검색 120번
};

export const SESSION_DAYS = 30;

// 글에 넣을 수 있는 GIF 의 도메인(와 그 하위 도메인). Klipy 가 GIF 파일을 내려주는 주소예요.
// 실제 검색 결과의 주소가 다르면 여기와 site/index.html 의 CSP(img-src)를 같이 고쳐 주세요.
export const GIF_HOSTS = ['klipy.com', 'klipy.co'];

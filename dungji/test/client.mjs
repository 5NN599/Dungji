// 테스트 전용: 로그인 토큰을 기억하는 가짜 브라우저 (API 를 직접 호출)
import { handle } from '../worker/src/index.js';

export const ORIGIN = 'https://dungji.kro.kr';
export const baseEnv = (db, extra = {}) => ({
  DB: db,
  ALLOWED_ORIGINS: ORIGIN,
  SITE_URL: ORIGIN,
  PBKDF2_ITERATIONS: '10000', // 테스트가 빨리 돌도록 (실제 기본값은 100000)
  ...extra,
});

export class Client {
  constructor(env, ip = '1.1.1.1') {
    this.env = env;
    this.ip = ip;
    this.token = null;
  }

  async call(method, path, body, headers = {}) {
    const h = { 'CF-Connecting-IP': this.ip, Origin: ORIGIN, ...headers };
    if (this.token) h.Authorization = `Bearer ${this.token}`;
    const init = { method, headers: h };
    if (body !== undefined) {
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
      h['Content-Type'] = 'application/json';
    }
    const res = await handle(new Request('https://api.test' + path, init), this.env);
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  }

  get(path, headers) {
    return this.call('GET', path, undefined, headers);
  }
  post(path, body, headers) {
    return this.call('POST', path, body ?? {}, headers);
  }
  del(path, headers) {
    return this.call('DELETE', path, undefined, headers);
  }

  async signup(username, nickname, password = 'password1') {
    const r = await this.post('/api/signup', { username, nickname, password });
    if (r.json && r.json.token) this.token = r.json.token;
    return r;
  }
  async login(username, password) {
    const r = await this.post('/api/login', { username, password });
    if (r.json && r.json.token) this.token = r.json.token;
    return r;
  }
}

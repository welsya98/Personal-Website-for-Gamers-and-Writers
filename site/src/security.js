// 보안 공통 함수: 응답 보안 헤더, 방문자 IP 해시·요청 한도, 비밀번호 해시, 로그인 쿠키, CSRF
import { siteConfig } from './config.js';
import { getSetting, randomHex } from './lib.js';

const enc = new TextEncoder();

// ---------- 응답 공통 보안 헤더 (여러 파일이 함께 씀) ----------
const CSP_BASE = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";
/**
 * 화면(HTML) 응답용 콘텐츠 보안 정책: 위 기본값 + 스크립트는 이 사이트의 파일과, 이번 응답에 직접 넣은 스크립트(nonce)만.
 * → 글 본문에 <script> 나 onclick 같은 코드가 들어가 있어도(관리자 비밀번호가 털린 경우 등) 방문자 브라우저에서 실행되지 않음
 */
export const pageCsp = (nonce) => `${CSP_BASE}; script-src 'self' 'nonce-${nonce}'`;
/** JSON 응답 (저장하지 않음) */
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: baseHeaders({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }),
  });
}

export function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    // 이 주소는 앞으로 1년간 HTTPS 로만 접속 (공용 와이파이 등에서 http 로 가로채는 공격 방지. http 로컬 테스트에는 영향 없음)
    'Strict-Transport-Security': 'max-age=31536000',
    // 쓰지 않는 기기 기능(카메라·마이크·위치·결제·USB 등)은 이 사이트에서 아예 못 쓰게
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
    // 기본 콘텐츠 보안 정책: 플러그인(object·embed) 금지, <base> 로 주소 기준 바꾸기 금지,
    // 다른 사이트가 이 사이트를 액자(iframe)에 넣기 금지, 폼은 이 사이트로만 보냄.
    // 화면(HTML) 응답은 htmlResponse 가 스크립트 제한(nonce, 위 pageCsp)을 더한 값으로, 사진 응답은 serveUpload 가 더 엄격한 값으로 덮어씀
    'Content-Security-Policy': CSP_BASE,
    ...extra,
  };
}

// ---------- 접속한 사람 구분 (로그인 잠금·댓글 도배 방지용) ----------
/**
 * 방문자 IP 해시에 섞는 값. 처음 쓸 때 한 번 만들어 둠.
 * 로그인 서명 비밀값(secret)과 따로 둠 → "모든 기기에서 로그아웃"으로 비밀값을 바꿔도 방문자의 댓글 도배 제한·로그인 실패 횟수가 초기화되지 않음
 */
export async function ipSaltOf(c) {
  if (c.site.ipSalt) return c.site.ipSalt;
  await c.env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING').bind('ip_salt', randomHex(16)).run();
  c.site.ipSalt = await getSetting(c.env, 'ip_salt'); // 동시에 만든 요청이 있어도 먼저 들어간 값 하나로
  return c.site.ipSalt;
}

/**
 * IP 원문은 저장하지 않고 해시만. IPv6 는 앞 64비트(/64)로 묶어서 셈:
 * 집·휴대폰 하나가 보통 /64 묶음 전체를 받아 주소를 마음대로 바꿀 수 있어서, 주소 하나씩 세면 잠금을 쉽게 피해 감.
 * @param {string} secret  섞는 값 (ipSaltOf)
 * @param {string} purpose 'login' / 'comment' 처럼 용도별로 다른 값이 나오게 하는 구분자
 */
export async function ipHash(request, secret, purpose, v6Bits = 64) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(`${purpose}|${secret || ''}|${ipGroup(request.headers.get('CF-Connecting-IP') || '', v6Bits)}`));
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 같은 곳(IP, IPv6 는 /64 묶음)에서 1분에 limit 번 넘게 오면 true (검색·조회수·비밀번호 시도 등을 DB 에 닿기 전에 거름).
 * 이 서버(Cloudflare 의 한 처리 단위)의 메모리에만 잠깐 셈 (DB 에 쓰지 않음 → 비용 없음. 서버가 여럿이면 각자 셈)
 * name 별로 따로 셈. 한도를 넘은 뒤의 요청은 기록하지 않음 → 한 곳이 몰아쳐도 기억하는 양이 limit 개를 넘지 않음
 */
const hitMaps = new Map();
export function tooOften(name, request, limit, v6Bits = 64) {
  const ip = ipGroup(request.headers.get('CF-Connecting-IP') || '', v6Bits);
  if (!ip) return false;
  let hits = hitMaps.get(name);
  if (!hits) hitMaps.set(name, (hits = new Map()));
  const now = Date.now();
  if (hits.size > 5000) {
    // 메모리가 계속 늘지 않게: 1분 넘게 오지 않은 곳부터 지움 (모두 지우면 그 순간 모든 제한이 풀리므로)
    for (const [k, ts] of hits) if (!(now - ts[ts.length - 1] < 60e3)) hits.delete(k);
    for (const k of hits.keys()) { if (hits.size <= 4000) break; hits.delete(k); }
  }
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  hits.delete(ip); // 다시 넣어 맨 뒤로 → 정리할 때 오래 조용했던 곳부터 지워지고, 지금 몰아치는 곳의 제한은 남음
  if (recent.length >= limit) { hits.set(ip, recent); return true; }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}

/** IPv4 는 그대로, IPv6 는 앞 4묶음(/64, v6Bits 로 바꿀 수 있음: 48 이면 앞 3묶음)만. '::' 줄임 표기도 풀어서 계산 */
export function ipGroup(ip, v6Bits = 64) {
  ip = String(ip).trim();
  // '::ffff:203.0.113.9' 처럼 IPv6 모양에 IPv4 가 들어 있으면 IPv4 부분만 씀
  // (그대로 /64 로 묶으면 이런 주소를 쓰는 모든 사람이 한 칸을 같이 써서, 한 사람이 틀리면 모두가 잠김)
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const a = head ? head.split(':') : [];
  const b = ip.includes('::') && tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  const n = v6Bits / 16; // 앞에서 몇 묶음(16비트씩)
  // (이상한 값이 와도 NaN 대신 0)
  return full.slice(0, n).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/' + v6Bits;
}

// ---------- 암호 관련 ----------


function toB64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}
function fromB64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

/** 길이가 같을 때만 비교하는 상수 시간 비교 */
function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// PBKDF2-SHA256. Workers 무료 요금제의 CPU 한도(요청당 10ms)를 넘지 않도록 정한 반복 횟수 (약 2ms).
// 유료 요금제라면 100000(Workers 최대치)까지 올려도 됩니다. 횟수는 해시에 함께 저장되므로 바꿔도 기존 비밀번호는 그대로 동작합니다.
const PBKDF2_ITER = 20000;

async function pbkdf2(password, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(password, salt, PBKDF2_ITER);
  return `pbkdf2$${PBKDF2_ITER}$${toB64(salt)}$${toB64(bits)}`;
}

export async function verifyPassword(password, stored) {
  const p = String(stored || '').split('$');
  if (p.length !== 4 || p[0] !== 'pbkdf2') return false;
  const bits = await pbkdf2(password, fromB64(p[2]), parseInt(p[1], 10));
  return safeEqual(toB64(bits), p[3]);
}

// ---------- 로그인 세션 (서버 저장소 없이 서명된 쿠키) ----------
const COOKIE = 'site_s';
/** 로그인 쿠키가 있는지만 봄 (맞는지는 아님: 비공개 사진처럼 없으면 바로 거절해도 되는 곳의 빠른 확인용) */
export const hasSessionCookie = (request) => !!getCookie(request, COOKIE);

export function getCookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) {
      // 깨진 값(%E0 처럼 잘못된 % 표기)은 없는 쿠키로 봄 — 그대로 두면 사이트 전체가 오류 화면이 됨
      try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; }
    }
  }
  return null;
}

/**
 * 로그인 쿠키를 확인할 때 쓰는 서명 비밀값. 관리자 비밀번호가 없으면(설치 전, "비밀번호를 잊었어요"로 지운 뒤) null
 * → 그동안에는 예전에 발급된 쿠키가 있어도 관리자로 보지 않음 (새 비밀번호를 정하면 비밀값도 새로 바뀜: install.js)
 */
export const sessionSecret = (site) => (site.adminHash !== null ? site.secret : null);

/** 업데이트 요청처럼 사이트 설정 전체를 읽지 않는 곳에서: 위와 같은 기준의 비밀값을 쿼리 하나로 */
export async function readSessionSecret(env) {
  const { results } = await env.DB.prepare("SELECT k, v FROM settings WHERE k IN ('secret', 'admin_hash')").all();
  const s = Object.fromEntries(results.map((r) => [r.k, r.v]));
  return s.admin_hash != null ? s.secret || null : null;
}

/** 쿠키 검증 → { admin, nonce } */
export async function readSession(request, secret) {
  const raw = getCookie(request, COOKIE);
  if (!raw) return { admin: false };
  const [exp, nonce, sig] = raw.split('.');
  if (!exp || !nonce || !sig || Date.now() > parseInt(exp, 10)) return { admin: false };
  if (!secret) return { admin: false };
  const ok = safeEqual(await hmacHex(secret, `${exp}.${nonce}`), sig);
  return ok ? { admin: true, nonce, secret } : { admin: false };
}

export async function makeSessionCookie(env, secure) {
  const secret = await getSetting(env, 'secret');
  const days = siteConfig(env).sessionDays;
  const exp = Date.now() + days * 86400e3;
  const nonce = randomHex(16);
  const sig = await hmacHex(secret, `${exp}.${nonce}`);
  return `${COOKIE}=${exp}.${nonce}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`;
}

// ---------- 믿는 기기 표시 (로그인에 성공한 적 있는 브라우저) ----------
// 사이트 전체 로그인 잠금(여러 IP 로 나눠 맞혀 보는 공격 대비)은 관리자 본인도 막음 → 공격자가 일부러 계속 틀려 관리자를 묶어 둘 수 있음.
// 그래서 로그인에 성공한 브라우저에는 서명된 표시를 1년 남기고, 그 브라우저는 전체 잠금을 건너뜀 (그 사람(IP) 몫의 5번 제한은 그대로).
// 로그인 서명 비밀값으로 서명 → "모든 기기에서 로그아웃"·비밀번호 변경으로 비밀값이 바뀌면 함께 무효
const TRUST_COOKIE = 'site_t';
const TRUST_DAYS = 365;
export async function makeTrustCookie(env, secure) {
  const secret = await getSetting(env, 'secret');
  const exp = Date.now() + TRUST_DAYS * 86400e3;
  const nonce = randomHex(16);
  const sig = await hmacHex(secret, `trust:${exp}.${nonce}`);
  return `${TRUST_COOKIE}=${exp}.${nonce}.${sig}; Path=/login; HttpOnly; SameSite=Lax; Max-Age=${TRUST_DAYS * 86400}${secure ? '; Secure' : ''}`;
}
export async function isTrustedDevice(request, secret) {
  const raw = getCookie(request, TRUST_COOKIE);
  if (!raw || !secret) return false;
  const [exp, nonce, sig] = raw.split('.');
  if (!exp || !nonce || !sig || !(Date.now() < parseInt(exp, 10))) return false;
  return safeEqual(await hmacHex(secret, `trust:${exp}.${nonce}`), sig);
}

export function clearSessionCookie(secure) {
  return `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

/** 관리자용 CSRF 토큰 (세션 쿠키에 묶임) */
export async function csrfToken(session) {
  if (!session.admin) return '';
  return (await hmacHex(session.secret, 'csrf:' + session.nonce)).slice(0, 40);
}

export async function csrfOk(session, token) {
  if (!session.admin || typeof token !== 'string') return false;
  return safeEqual(await csrfToken(session), token);
}

/** POST 요청이 같은 사이트에서 왔는지 (로그인·설치·댓글·로그아웃처럼 보안 토큰이 없거나 그 전에 확인하는 요청용) */
export function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // 일부 구형 브라우저는 Origin을 보내지 않음 (SameSite 쿠키로 보완)
  return origin === new URL(request.url).origin;
}

// 보안 공통 함수: 응답 보안 헤더, 방문자 IP 해시·요청 한도, 비밀번호 해시, 로그인 쿠키, CSRF
import { siteConfig } from './config.js';
import { getSetting, randomHex } from './lib.js';

const enc = new TextEncoder();

// ---------- 보안 헤더 ----------
const CSP_BASE = "object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'";
// HTML 응답: 스크립트는 사이트 파일과 nonce 붙은 것만 (본문에 끼어든 <script>·onclick 은 실행 안 됨)
export const pageCsp = (nonce) => `${CSP_BASE}; script-src 'self' 'nonce-${nonce}'`;
export function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: baseHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    }),
  });
}

export function baseHeaders(extra = {}) {
  return {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Frame-Options': 'SAMEORIGIN',
    'Strict-Transport-Security': 'max-age=31536000',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()',
    // HTML 응답은 pageCsp(nonce)로, 사진 응답은 더 엄격한 값으로 덮어씀
    'Content-Security-Policy': CSP_BASE,
    ...extra,
  };
}

// ---------- 접속한 사람 구분 ----------
// IP 해시용 소금: secret 과 따로 둠 (모든 기기 로그아웃으로 secret 이 바뀌어도 시도 제한이 초기화되지 않게)
export async function ipSaltOf(c) {
  if (c.site.ipSalt) return c.site.ipSalt;
  await c.env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING')
    .bind('ip_salt', randomHex(16)).run();
  c.site.ipSalt = await getSetting(c.env, 'ip_salt'); // 동시 요청이 있어도 먼저 들어간 값 하나로
  return c.site.ipSalt;
}

// IP 는 해시만 저장. IPv6 는 /64 로 묶음 (한 집이 /64 전체를 받아 주소를 바꿔 가며 잠금을 피할 수 있으므로)
export async function ipHash(request, secret, purpose, v6Bits = 64) {
  const d = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`${purpose}|${secret || ''}|${ipGroup(request.headers.get('CF-Connecting-IP') || '', v6Bits)}`),
  );
  return [...new Uint8Array(d)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 같은 곳에서 1분에 limit 번 넘게 오면 true. DB 에 닿기 전에 거르려고 이 서버 메모리에만 셈
const hitMaps = new Map();
export function tooOften(name, request, limit, v6Bits = 64) {
  const ip = ipGroup(request.headers.get('CF-Connecting-IP') || '', v6Bits);
  if (!ip) return false;
  let hits = hitMaps.get(name);
  if (!hits) hitMaps.set(name, (hits = new Map()));
  const now = Date.now();
  if (hits.size > 5000) {
    // 조용한 곳부터 지움 (모두 지우면 그 순간 모든 제한이 풀림)
    for (const [k, ts] of hits) if (!(now - ts[ts.length - 1] < 60e3)) hits.delete(k);
    for (const k of hits.keys()) { if (hits.size <= 4000) break; hits.delete(k); }
  }
  const recent = (hits.get(ip) || []).filter((t) => now - t < 60e3);
  hits.delete(ip); // 다시 넣어 맨 뒤로 (정리 때 몰아치는 곳은 남게)
  if (recent.length >= limit) { hits.set(ip, recent); return true; }
  recent.push(now);
  hits.set(ip, recent);
  return false;
}

export function ipGroup(ip, v6Bits = 64) {
  ip = String(ip).trim();
  // '::ffff:1.2.3.4' 는 IPv4 부분만 (/64 로 묶으면 이런 주소 쓰는 모두가 함께 잠김)
  const v4 = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(ip);
  if (v4) return v4[1];
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const a = head ? head.split(':') : [];
  const b = ip.includes('::') && tail ? tail.split(':') : [];
  const full = ip.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  const n = v6Bits / 16;
  return full.slice(0, n).map((x) => (parseInt(x, 16) || 0).toString(16)).join(':') + '::/' + v6Bits;
}

// ---------- 암호 관련 ----------
function toB64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)));
}
function fromB64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function safeEqual(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function hmacHex(secret, msg) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// 무료 요금제 CPU 한도(10ms) 안에 들게 정한 값. 횟수는 해시에 저장되므로 바꿔도 기존 비밀번호는 동작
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

// ---------- 로그인 세션 (서명된 쿠키) ----------
const COOKIE = 'site_s';
// 쿠키가 있는지만 봄 (검증 아님: 빠른 거절용)
export const hasSessionCookie = (request) => !!getCookie(request, COOKIE);

export function getCookie(request, name) {
  const c = request.headers.get('Cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) {
      // 깨진 % 표기는 없는 쿠키로 (아니면 사이트 전체가 오류)
      try { return decodeURIComponent(part.slice(i + 1)); } catch { return null; }
    }
  }
  return null;
}

// 관리자 비밀번호가 없으면 null → 예전 쿠키가 있어도 관리자로 보지 않음
export const sessionSecret = (site) => (site.adminHash !== null ? site.secret : null);

export async function readSessionSecret(env) {
  const { results } = await env.DB.prepare("SELECT k, v FROM settings WHERE k IN ('secret', 'admin_hash')").all();
  const s = Object.fromEntries(results.map((r) => [r.k, r.v]));
  return s.admin_hash != null ? s.secret || null : null;
}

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

// ---------- 믿는 기기 표시 ----------
// 로그인에 성공한 브라우저는 사이트 전체 잠금을 건너뜀 (공격자가 관리자를 묶어 두지 못하게). secret 이 바뀌면 무효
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

export async function csrfToken(session) {
  if (!session.admin) return '';
  return (await hmacHex(session.secret, 'csrf:' + session.nonce)).slice(0, 40);
}

export async function csrfOk(session, token) {
  if (!session.admin || typeof token !== 'string') return false;
  return safeEqual(await csrfToken(session), token);
}

// 보안 토큰이 없는 POST(로그인·설치·댓글 등)용 같은 사이트 확인
export function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true; // 구형 브라우저는 Origin 을 안 보냄 (SameSite 쿠키로 보완)
  return origin === new URL(request.url).origin;
}

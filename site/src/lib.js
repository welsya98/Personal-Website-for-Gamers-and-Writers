// 공통 함수: HTML 이스케이프, 날짜, 요약문, DB 설정값, 로그인(서명 쿠키), 비밀번호 해시
import { DEFAULT_SITE, siteConfig } from './config.js';

const enc = new TextEncoder();

// ---------- 문자열 ----------
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
export function h(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

// ---------- 사이트 설정 (settings 테이블, 없으면 config.js 기본값) ----------
// 헤더 안 사이트 이름 글꼴 (설정 → 디자인 → 사이트 이름). [값, 설정 화면 이름]
// 나눔손글씨는 public/assets/fonts/nanum/<값>.css (64글자씩 나눈 웹폰트 → 화면에 쓰인 글자 조각만 받음)
export const TITLE_FONTS = [
  ['pretendard', '프리텐다드 (기본)'],
  ['maruburi', '마루 부리'],
  ['neuris', '나눔손글씨 느릿느릿체'],
  ['baeeunhye', '나눔손글씨 배은혜체'],
  ['sonpyeonji', '나눔손글씨 손편지체'],
  ['amsterdam', '나눔손글씨 암스테르담'],
  ['dobi', '나눔손글씨 행복한 도비'],
];
export const HAND_FONTS = TITLE_FONTS.slice(2).map(([k]) => k);
export const titleFontOf = (v) => (TITLE_FONTS.some(([k]) => k === v) ? v : 'pretendard');

/** 매 요청마다 한 번 읽음. home_html(첫 페이지 내용)은 용량이 클 수 있어 제외 (첫 페이지에서만 따로 읽음) */
export async function loadSite(env) {
  let s = {};
  try {
    const { results } = await env.DB.prepare("SELECT k, v FROM settings WHERE k NOT IN ('home_html', 'update_job', 'update_history', 'update_manifest', 'update_rollback', 'error_log')").all(); // 업데이트 작업 기록은 매 요청마다 읽을 필요 없음
    s = Object.fromEntries(results.map((r) => [r.k, r.v]));
  } catch (e) {
    if (!/no such table/i.test(String(e && e.message))) throw e; // 설치 전
  }
  let categories = DEFAULT_SITE.categories;
  try {
    const parsed = JSON.parse(s.categories || 'null');
    if (Array.isArray(parsed) && parsed.length) categories = parsed;
  } catch { /* 기본값 사용 */ }
  // 프로필 편집 내용 (닉네임·사진·꾸미기 색을 꺼내 씀). 없거나 깨졌으면 빈 값
  let pf = {};
  try { pf = JSON.parse(s.profile_data || 'null') || {}; } catch { /* 없음 */ }
  return {
    title: s.site_title || DEFAULT_SITE.title,
    titleSaved: !!s.site_title, // 사이트 제목을 직접 저장했는지 (설정 화면 입력란을 비워 둘지 정할 때 씀)
    desc: s.site_desc ?? DEFAULT_SITE.desc,
    allLabel: s.all_label || DEFAULT_SITE.allLabel,
    profileLabel: s.profile_label || DEFAULT_SITE.profileLabel,
    profileEnabled: s.profile_enabled == null ? DEFAULT_SITE.profileEnabled : s.profile_enabled === '1',
    profileHasContent: s.profile_has_content === '1',
    // 관리자 닉네임: 프로필 편집의 "닉네임" → 없으면 '무명' (댓글 작성자 이름 등에 사용).
    // 예전에는 메뉴 이름('소개')을 대신 썼는데, 댓글에 '소개'라고 나오는 게 어색해서 바꿈
    adminNick: String(pf.nickname || '').trim() || '무명',
    // 프로필 편집에서 올린 프로필 사진 + 그 테두리 색 (왼쪽 메뉴의 프로필 버튼 위에 표시, 사진이 없으면 '')
    adminPhoto: /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/.test(String(pf.photo || '')) ? String(pf.photo) : '',
    adminPhotoRing: normColor((pf.colors || {}).soft) || DEFAULT_PF_SOFT,
    // 사이트 포인트 색 (#rrggbb, 없으면 '' = 기본 보라 #7044c4)
    accentColor: /^#[0-9a-f]{6}$/i.test(s.accent_color || '') ? s.accent_color.toLowerCase() : '',
    // 파비콘(브라우저 탭 아이콘): 설정 → 디자인에서 올린 PNG. 비어 있으면 아이콘 없음
    favicon: /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.png$/.test(s.favicon || '') ? s.favicon : '',
    // 헤더 안 사이트 이름 정렬: left(기본, 본문·메뉴 왼쪽 끝에 맞춤) / center / right
    titleAlign: ['center', 'right'].includes(s.title_align) ? s.title_align : 'left',
    // 헤더 안 사이트 이름 글꼴 (TITLE_FONTS 중 하나, 기본 프리텐다드)
    titleFont: titleFontOf(s.title_font),
    // 사이트 이름 굵게 (기본 켬)
    titleBold: s.title_bold !== '0',
    // 사이트 이름 밑 물결 밑줄 (기본 끔)
    titleWave: s.title_wave === '1',
    // 물결 밑줄 색: accent(포인트 색, 기본) / text(사이트 이름 글자색)
    titleWaveColor: s.title_wave_color === 'text' ? 'text' : 'accent',
    // 헤더 왼쪽 위 접힌 종이 모서리 장식 (기본 켬, '0' 이면 끔)
    headerCorner: s.header_corner !== '0',
    categories,
    categoriesRaw: s.categories ?? null,           // DB 에 저장된 그대로의 카테고리 글자 (설정 저장 충돌 확인용: settings.js 의 catsBase)
    secret: s.secret || null,
    ipSalt: s.ip_salt || null,                      // 방문자 IP 해시에 섞는 값 (ipSaltOf). 로그인 비밀값과 따로 둠
    adminHash: s.admin_hash ?? null,
    // DB 구조 변경 번호 (migrate.js). 없으면 0
    schemaVersion: parseInt(s.schema_version, 10) || 0,
    codeVersion: s.code_version || '',              // 이 DB 를 마지막으로 쓴 사이트 코드의 버전 (버튼이 아닌 방법으로 버전이 바뀐 것을 알아챔: updater.js 의 noteVersionChange)
    updateNotice: s.update_notice || '',            // 새 버전 알림: 마지막으로 GitHub 에 물어본 결과 (updater.js)
    updateDismissed: s.update_notice_dismissed || '', // 새 버전 알림: 관리자가 닫은 버전
    errorUnseen: s.error_unseen || '0',             // 관리자가 아직 확인하지 않은 서버 오류 수 (errors.js)
    postCountsRaw: s.post_counts ?? null,           // 카테고리·공개 여부별 글 수를 세어 둔 것 (counts.js 의 countRows, 없으면 null)
  };
}

/**
 * 설정 화면의 소분류 탭 줄 (디자인·관리 탭이 같이 씀. 동작은 settings.js).
 * subs: [[이름, 표시 글자], …]  open: 처음 열 소분류(실행 직후 등 — 없으면 마지막에 보던 것)
 * 자바스크립트가 꺼져 있으면 탭 줄은 숨은 채로 모든 소분류가 차례로 보임
 */
export function subTabs(subs, label, open = '') {
  return `<nav class="set-subtabs" role="tablist" aria-label="${h(label)}" data-subtabs ${open ? `data-sub-open="${h(open)}"` : ''} hidden>
      ${subs.map(([k, name], i) => `<button type="button" role="tab" id="sub-${k}" aria-controls="subpanel-${k}" data-sub="${k}" aria-selected="${i === 0}" ${i ? 'tabindex="-1"' : ''}>${name}</button>`).join('')}
    </nav>`;
}

export function findCat(site, key) {
  return site.categories.find((x) => x.key === key) || null;
}

// 기본 색 (설정에서 바꾸지 않았을 때)
export const DEFAULT_ACCENT = '#7044c4';     // 사이트 포인트 색
export const DEFAULT_PF_SOFT = '#efe8fb';    // 프로필: 프로필 사진 테두리·키워드 배경
export const DEFAULT_PF_INK = '#5a2ead';     // 프로필: 키워드 글씨

/** 색 입력칸: 색 고르기 + 색상 코드(#RRGGBB) 직접 입력 + 기본값으로 */
export function colorField(name, value, def, label = '') {
  const v = normColor(value) || def;
  return `<div class="color-field" data-color-field data-default="${def}">
    ${label ? `<span class="color-label">${h(label)}</span>` : ''}
    <input type="color" value="${v}" data-color-pick aria-label="${h(label || '색')} 고르기">
    <input type="text" ${name.startsWith('data-') ? name : `name="${name}"`} value="${v.toUpperCase()}" maxlength="7" spellcheck="false" autocomplete="off" data-color-code aria-label="${h(label || '색')} 코드" placeholder="${def.toUpperCase()}">
    <button type="button" class="btn sm" data-color-reset>기본값 ${def.toUpperCase()}</button>
  </div>`;
}

/** 색상 코드 검사·정리: '#7044C4' / '7044c4' / '#74c' → '#7744cc', 아니면 '' */
export function normColor(v) {
  let s = String(v || '').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(s)) s = s.split('').map((ch) => ch + ch).join('');
  return /^[0-9a-f]{6}$/.test(s) ? '#' + s : '';
}

export function categoryName(site, key) {
  const cat = findCat(site, key);
  return cat ? cat.name : key;
}

export function stars(n) {
  n = Math.max(0, Math.min(5, parseInt(n, 10) || 0));
  return '★'.repeat(n) + '☆'.repeat(5 - n);
}

export function mbSubstr(s, len) {
  return Array.from(String(s ?? '')).slice(0, len).join('');
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', middot: '·', copy: '©' };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

/** 목록용 요약문: 태그를 뺀 글자(plainText 결과)를 len 자로 자름 */
export function excerpt(text, len = 160) {
  const chars = Array.from(String(text));
  return chars.length > len ? chars.slice(0, len).join('') + '…' : chars.join('');
}

/** HTML 본문 → 태그를 걷어 낸 글자만 (검색용 본문·요약문에 씀) */
export function plainText(html) {
  let s = String(html);
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(br|\/p|\/div|\/h\d|\/li|\/blockquote)[^>]*>/gi, ' ');
  s = s.replace(/<[^>]*>/g, '');
  s = stripYouTubeMarks(decodeEntities(s)).replace(/\s+/g, ' ').trim(); // \s 는 줄바꿈 없는 공백(U+00A0)도 포함
  return s;
}

/** 본문 첫 이미지 src */
export function firstImageSrc(html) {
  const m = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/i.exec(String(html));
  return m ? decodeEntities(m[1]) : null;
}

/** 본문 출력 시 이미지 지연 로딩 적용 + #유튜브주소 → 영상 */
export function renderContent(html) {
  const s = String(html).replace(/<img\b(?![^>]*\bloading\s*=)/gi, '<img loading="lazy" decoding="async"');
  return wrapPlainUrls(embedYouTube(s));
}

// ---------- 유튜브 영상 넣기 ----------
// 본문에 "#https://youtu.be/영상ID" 처럼 샵(#) 바로 뒤에 유튜브 주소를 적으면 그 자리에 영상을 넣음.
// youtu.be 단축 주소, youtube.com/watch?v=, /shorts/, /live/, /embed/ 모두 됨. ?t=90 같은 시작 시간도 반영.
// 주소가 링크(<a>)로 바뀌어 있어도 됨. 샵이 없는 그냥 주소는 건드리지 않음.
const YT_URL = String.raw`https?:\/\/(?:www\.|m\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s<"]*?&(?:amp;)?)?v=|shorts\/|live\/|embed\/))([\w-]{11})([^\s<"]*)`;
const YT_MARK = String.raw`#\s*(?:<a\b[^>]*>\s*)?` + YT_URL + String.raw`\s*(?:<\/a>)?`;
// 한 문단에 #주소만 있으면 문단째 영상으로 바꿈 (빈 문단이 남지 않게)
// (문단 앞 공백은 (?:&nbsp;|\s)* 하나로만 셈: \s* 를 앞에 또 두면 공백이 아주 길 때 맞춰 보는 경우의 수가 제곱으로 늘어 느려짐)
const YT_PARA_RE = new RegExp(String.raw`<p\b[^>]*>(?:&nbsp;|\s)*` + YT_MARK + String.raw`(?:&nbsp;|\s|<br\s*\/?>)*<\/p>`, 'gi');
const YT_INLINE_RE = new RegExp(YT_MARK, 'gi');

function ytEmbed(id, rest) {
  const t = /[?&](?:amp;)?(?:t|start)=(\d+)s?\b/.exec(rest || '');
  const start = t ? `?start=${t[1]}` : '';
  // 영상 ID 는 [영문·숫자·_-] 11자로만 받으므로 그대로 넣어도 안전
  return `<div class="yt-embed"><iframe src="https://www.youtube-nocookie.com/embed/${id}${start}" title="YouTube 동영상" loading="lazy" ` +
    `allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" ` +
    `referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;
}

function embedYouTube(html) {
  return String(html)
    .replace(YT_PARA_RE, (m, id, rest) => ytEmbed(id, rest))
    .replace(YT_INLINE_RE, (m, id, rest) => ytEmbed(id, rest));
}

/** 요약문용: #유튜브주소 표시는 빼기 */
function stripYouTubeMarks(text) {
  return String(text).replace(new RegExp(String.raw`#\s*` + YT_URL, 'gi'), ' ');
}

/**
 * 본문 글자 속 긴 덩어리(주소 https://…, 12글자 이상 영문·숫자 등 띄어쓰기 없는 비한글 문자열)를
 * <span class="brk"> 로 감쌈 → CSS에서 아무 글자에서나 줄바꿈되게. (양쪽 정렬 시 앞 줄이 벌어지는 것 방지)
 * 짧은 영어 단어는 그대로 둠. 태그 안(속성값)과 <script>/<style>/<a>/<pre>/<code>/<textarea> 안은 건드리지 않음.
 */
function wrapPlainUrls(html) {
  const parts = html.split(/(<[^>]*>)/);
  const skipTags = /^(script|style|a|pre|code|textarea)$/i;
  let skip = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part.startsWith('<')) {
      const m = /^<(\/?)([a-z0-9]+)/i.exec(part);
      if (m && skipTags.test(m[2]) && !/\/>$/.test(part)) skip += m[1] ? (skip > 0 ? -1 : 0) : 1;
      continue;
    }
    if (skip === 0) {
      // 띄어쓰기·한글이 아닌 문자가 12자 이상 이어진 덩어리 (엔티티 &amp; 등은 그대로 포함되어 깨지지 않음)
      parts[i] = part.replace(/[^\s ᄀ-ᇿ㄰-㆏가-힯]{12,}/g, (u) => `<span class="brk">${u}</span>`);
    }
  }
  return parts.join('');
}

// ---------- 날짜 (DB에는 한국 시간 'YYYY-MM-DD HH:MM:SS' 문자열로 저장) ----------
export const kstAt = (ms, len = 19) => new Date(ms + 9 * 3600e3).toISOString().slice(0, len).replace('T', ' ');
export const nowKst = () => kstAt(Date.now());
export const minutesAgo = (min) => kstAt(Date.now() - min * 60e3);

export const errorList = (errors) => errors.map((e) => `<p class="error">${h(e)}</p>`).join('');

export function fmtDate(dt, withTime = true) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(dt));
  if (!m) return String(dt);
  const d = `${m[1]}. ${m[2]}. ${m[3]}.`; // 월·일은 두 자리 (2026. 12. 02.)
  return withTime ? `${d} ${m[4]}:${m[5]}` : d;
}

export function isoKst(dt) {
  return String(dt).replace(' ', 'T') + '+09:00';
}

// ---------- 설정값 (settings 테이블) ----------
export async function getSetting(env, key) {
  const row = await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(key).first();
  return row ? row.v : null;
}

/**
 * 글 수를 세어 둔 값(post_counts)을 "다시 세야 함"으로 표시하는 문장. 글을 쓰거나 지우거나 카테고리를 옮길 때 함께 실행.
 * 표시마다 다른 값을 써서, 세는 도중에 글이 바뀐 경우를 알아챌 수 있게 함 (counts.js 의 countRows)
 */
export function countsStaleStmt(env) {
  return upsertStmt(env, 'post_counts', 'stale:' + randomHex(4));
}

/** 설정값 저장 문장 (여러 개를 DB.batch 로 한 번에 실행할 때 사용) */
export function upsertStmt(env, key, value) {
  return env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(key, value);
}

export async function setSetting(env, key, value) {
  await upsertStmt(env, key, value).run();
}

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

export function randomHex(bytes = 16) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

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

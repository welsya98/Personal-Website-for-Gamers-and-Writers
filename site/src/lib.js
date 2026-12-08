// 공통 함수: HTML 이스케이프, 날짜, 요약문, DB 설정값
import { DEFAULT_SITE } from './config.js';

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

export function randomHex(bytes = 16) {
  const a = crypto.getRandomValues(new Uint8Array(bytes));
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

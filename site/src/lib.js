// 공통 함수: HTML 이스케이프, 날짜, 요약문, DB 설정값
import { DEFAULT_SITE } from './config.js';
import { imgSize, fitStyles } from '../public/assets/img-fit.js';

// ---------- 문자열 ----------
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
export function h(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}
export const textToHtml = (s) => h(s).replace(/\r?\n/g, '<br>');
export const UPLOAD_IMG_RE = /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/;

// ---------- 사이트 설정 ----------
// 헤더 높이(px). '' 은 비움: 그림이 있으면 그림 비율대로, 없으면 기본 높이
export const HEADER_H = { pc: 180, m: 110 };
export const hdPx = (v) => (/^\d{1,4}$/.test(String(v ?? '').trim()) && +v >= 20 && +v <= 1000 ? +v : '');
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

// 매 요청마다 읽음. home_html 은 클 수 있어 제외
export async function loadSite(env) {
  let s = {};
  try {
    const { results } = await env.DB.prepare("SELECT k, v FROM settings WHERE k NOT IN ('home_html', 'update_job', 'update_history', 'update_manifest', 'update_rollback', 'error_log')").all();
    s = Object.fromEntries(results.map((r) => [r.k, r.v]));
  } catch (e) {
    if (!/no such table/i.test(String(e && e.message))) throw e; // 설치 전
  }
  let categories = DEFAULT_SITE.categories;
  try {
    const parsed = JSON.parse(s.categories || 'null');
    if (Array.isArray(parsed) && parsed.length) categories = parsed;
  } catch { }
  let pf = {};
  try { pf = JSON.parse(s.profile_data || 'null') || {}; } catch { }
  return {
    title: s.site_title || DEFAULT_SITE.title,
    titleSaved: !!s.site_title,
    desc: s.site_desc ?? DEFAULT_SITE.desc,
    allLabel: s.all_label || DEFAULT_SITE.allLabel,
    profileLabel: s.profile_label || DEFAULT_SITE.profileLabel,
    profileEnabled: s.profile_enabled == null ? DEFAULT_SITE.profileEnabled : s.profile_enabled === '1',
    profileHasContent: s.profile_has_content === '1',
    newPostNotify: s.new_post_notify == null ? DEFAULT_SITE.newPostNotify : s.new_post_notify === '1',
    adminNick: String(pf.nickname || '').trim() || '무명',
    adminPhoto: UPLOAD_IMG_RE.test(String(pf.photo || ''))
      ? String(pf.photo) : '',
    adminPhotoRing: normColor((pf.colors || {}).soft) || DEFAULT_PF_SOFT,
    accentColor: /^#[0-9a-f]{6}$/i.test(s.accent_color || '') ? s.accent_color.toLowerCase() : '',
    // 포인트 색 버튼의 글자색: light(밝게) · dark(어둡게). 기본은 라이트 모드 밝게, 다크 모드 어둡게
    btnInkLight: s.btn_ink_light === 'dark' ? 'dark' : 'light',
    btnInkDark: s.btn_ink_dark === 'light' ? 'light' : 'dark',
    favicon: /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.png$/.test(s.favicon || '') ? s.favicon : '',
    titleAlign: ['center', 'right'].includes(s.title_align) ? s.title_align : 'left',
    titleFont: titleFontOf(s.title_font),
    titleBold: s.title_bold !== '0',
    titleWave: s.title_wave === '1',
    titleWaveColor: s.title_wave_color === 'text' ? 'text' : 'accent',
    headerCorner: s.header_corner !== '0',
    headerImage: UPLOAD_IMG_RE.test(s.header_image || '') ? s.header_image : '',
    headerDarkOn: s.header_dark_on === '1',
    headerImageDark: UPLOAD_IMG_RE.test(s.header_image_dark || '') ? s.header_image_dark : '',
    headerHPc: s.header_h_pc == null ? HEADER_H.pc : hdPx(s.header_h_pc),
    headerHM: s.header_h_m == null ? HEADER_H.m : hdPx(s.header_h_m),
    headerPos: ['top', 'center', 'bottom'].includes(s.header_pos) ? s.header_pos : 'center',
    headerFit: s.header_fit === 'orig' ? 'orig' : 'cover',
    categories,
    categoriesRaw: s.categories ?? null,           // 설정 저장 충돌 확인용
    secret: s.secret || null,
    ipSalt: s.ip_salt || null,                      // 로그인 비밀값과 따로 둠
    adminHash: s.admin_hash ?? null,
    schemaVersion: parseInt(s.schema_version, 10) || 0,
    codeVersion: s.code_version || '',
    updateNotice: s.update_notice || '',
    updateDismissed: s.update_notice_dismissed || '',
    errorUnseen: s.error_unseen || '0',
    postCountsRaw: s.post_counts ?? null,
  };
}

export function subTabs(subs, label, open = '') {
  return `<nav class="set-subtabs" role="tablist" aria-label="${h(label)}" data-subtabs ${open ? `data-sub-open="${h(open)}"` : ''} hidden>
      ${subs.map(([k, name], i) => `<button type="button" role="tab" id="sub-${k}" aria-controls="subpanel-${k}" data-sub="${k}" aria-selected="${i === 0}" ${i ? 'tabindex="-1"' : ''}>${name}</button>`).join('')}
    </nav>`;
}

export function findCat(site, key) {
  return site.categories.find((x) => x.key === key) || null;
}

export const DEFAULT_ACCENT = '#7044c4';
export const DEFAULT_ACCENT_DARK = '#a98bf0'; // 다크 모드의 기본 포인트 색 (entry.css 와 같은 값)
export const BTN_INK = { light: '#ffffff', dark: '#16171a' };
export const DEFAULT_PF_SOFT = '#efe8fb';
export const DEFAULT_PF_INK = '#5a2ead';

export function colorField(name, value, def, label = '') {
  const v = normColor(value) || def;
  return `<div class="color-field" data-color-field data-default="${def}">
    ${label ? `<span class="color-label">${h(label)}</span>` : ''}
    <input type="color" value="${v}" data-color-pick aria-label="${h(label || '색')} 고르기">
    <input type="text" ${name.startsWith('data-') ? name : `name="${name}"`} value="${v.toUpperCase()}" maxlength="7" spellcheck="false" autocomplete="off" data-color-code aria-label="${h(label || '색')} 코드" placeholder="${def.toUpperCase()}">
    <button type="button" class="btn sm" data-color-reset>기본값 ${def.toUpperCase()}</button>
  </div>`;
}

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

export function excerpt(text, len = 160) {
  const chars = Array.from(String(text));
  return chars.length > len ? chars.slice(0, len).join('') + '…' : chars.join('');
}

// 늘 같은 길이: 막대 길이로 가린 내용의 길이가 드러나지 않게
const SPOILER_BAR = '■■■■■';
// 따옴표 안의 '>' 는 태그 끝으로 보지 않음
const SPAN_TAG = /<(\/?)span\b(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
// 따옴표 없는 class=spoiler 도 (HTML 탭에서 손으로 쓴 것)
const CLASS_ATTR = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const isSpoilerTag = (tag) => {
  const m = CLASS_ATTR.exec(tag);
  return !!m && /(^|\s)spoiler(\s|$)/i.test(m[1] ?? m[2] ?? m[3]);
};

// 스포일러 내용을 막대로 바꿈 (요약문·검색·썸네일에 새지 않게). 닫는 태그가 없으면 끝까지 가림
function maskSpoilers(html) {
  const s = String(html ?? '');
  let out = '', from = 0, t;
  SPAN_TAG.lastIndex = 0;
  while ((t = SPAN_TAG.exec(s))) {
    if (t[1] || !isSpoilerTag(t[0])) continue;
    out += s.slice(from, t.index) + ' ' + SPOILER_BAR + ' ';
    let depth = 1, end = s.length, u;
    while ((u = SPAN_TAG.exec(s))) {
      depth += u[1] ? -1 : 1;
      if (depth === 0) { end = SPAN_TAG.lastIndex; break; }
    }
    from = end;
    SPAN_TAG.lastIndex = end;
    if (end === s.length) break;
  }
  return out + s.slice(from);
}

// 마지막 '>' 뒤의 '<' 는 태그가 될 수 없음 (닫히지 않은 '<' 가 많을 때 글 끝까지 거듭 훑지 않게)
export function stripTags(s) {
  const end = s.lastIndexOf('>') + 1;
  return s.slice(0, end).replace(/<[^>]*>/g, '') + s.slice(end);
}

export function plainText(html) {
  let s = String(html);
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = maskSpoilers(s);
  s = s.replace(/<(br|\/p|\/div|\/h\d|\/li|\/blockquote)[^>]*>/gi, ' ');
  s = stripTags(s);
  s = stripYouTubeMarks(decodeEntities(s)).replace(/\s+/g, ' ').trim();
  return s;
}

export function firstImageSrc(html) {
  const m = /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/i.exec(maskSpoilers(html));
  return m ? decodeEntities(m[1]) : null;
}

// 2열·3열 사진 묶음에 사진별 폭을 붙임 (사진만 든 묶음만). [^<>] 는 닫히지 않은 태그가 많은 글에서 느려지지 않게
const GROUP_RE = /<div\b([^<>]*\bimg-group\b[^<>]*)>((?:\s|<img\b[^<>]*>)*)<\/div>/gi;
function tagAttrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) out[m[1].toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? '';
  return out;
}
function fitGroups(html) {
  return html.replace(GROUP_RE, (all, attrs, inner) => {
    const cls = (tagAttrs(attrs).class || '').split(/\s+/);
    const cols = !cls.includes('img-group') ? 0 : cls.includes('cols-2') ? 2 : cls.includes('cols-3') ? 3 : 0;
    if (!cols) return all;
    const sizes = [...inner.matchAll(/<img\b([^<>]*)>/gi)].map((m) => { const a = tagAttrs(m[1]); return imgSize(a.width, a.height, a.style); });
    const styles = fitStyles(sizes, cols);
    if (!styles) return all;
    let i = 0;
    // 원래 style 이 있으면 뒤의 style 은 브라우저가 버리므로 앞에 넣고 이어 붙임
    return `<div data-fit${attrs}>${inner.replace(/<img\b([^<>]*)>/gi, (tag, a) => {
      const own = tagAttrs(a).style;
      return `<img style="${styles[i++]}${own ? ';' + own.replace(/"/g, '&quot;') : ''}"${a}>`;
    })}</div>`;
  });
}

export function renderContent(html) {
  const s = fitGroups(String(html)).replace(/<img\b(?![^>]*\bloading\s*=)/gi, '<img loading="lazy" decoding="async"');
  return wrapPlainUrls(embedYouTube(s));
}

// ---------- 유튜브 영상 넣기 ----------
const YT_URL = String.raw`https?:\/\/(?:www\.|m\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^\s<"]*?&(?:amp;)?)?v=|shorts\/|live\/|embed\/))([\w-]{11})([^\s<"]*)`;
const YT_MARK = String.raw`#\s*(?:<a\b[^>]*>\s*)?` + YT_URL + String.raw`\s*(?:<\/a>)?`;
// 문단 앞 공백은 한 번만 셈: \s* 를 또 두면 공백이 길 때 아주 느려짐
const YT_PARA_RE = new RegExp(String.raw`<p\b[^>]*>(?:&nbsp;|\s)*` + YT_MARK
  + String.raw`(?:&nbsp;|\s|<br\s*\/?>)*<\/p>`, 'gi');
const YT_INLINE_RE = new RegExp(YT_MARK, 'gi');

function ytEmbed(id, rest) {
  const t = /[?&](?:amp;)?(?:t|start)=(\d+)s?\b/.exec(rest || '');
  const start = t ? `?start=${t[1]}` : '';
  // 영상 ID 는 [\w-] 11자로만 받으므로 그대로 넣어도 안전
  return `<div class="yt-embed"><iframe src="https://www.youtube-nocookie.com/embed/${id}${start}" title="YouTube 동영상" loading="lazy" ` +
    `allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" ` +
    `referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div>`;
}

function embedYouTube(html) {
  return String(html)
    .replace(YT_PARA_RE, (m, id, rest) => ytEmbed(id, rest))
    .replace(YT_INLINE_RE, (m, id, rest) => ytEmbed(id, rest));
}

function stripYouTubeMarks(text) {
  return String(text).replace(new RegExp(String.raw`#\s*` + YT_URL, 'gi'), ' ');
}

function wrapPlainUrls(html) {
  const end = html.lastIndexOf('>') + 1; // stripTags 와 같은 이유
  const parts = html.slice(0, end).split(/(<[^>]*>)/);
  parts[parts.length - 1] += html.slice(end);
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
  const d = `${m[1]}. ${m[2]}. ${m[3]}.`;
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

// 표시마다 다른 값: 세는 도중 글이 바뀐 것을 알아채려고
export function countsStaleStmt(env) {
  return upsertStmt(env, 'post_counts', 'stale:' + randomHex(4));
}

export function upsertStmt(env, key, value) {
  return env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v')
    .bind(key, value);
}

export async function setSetting(env, key, value) {
  await upsertStmt(env, key, value).run();
}

export const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const fromB64 = (s) => Uint8Array.from(atob(String(s).trim()), (ch) => ch.charCodeAt(0));

export function randomHex(bytes = 16) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

// 글러+겜덕후를 위한 무료 개인 홈페이지 — Cloudflare Workers 버전 (D1 = 글·설정, R2 = 이미지, 진입점은 src/worker.js)
import { THUMB_WIDTH, ASSET_VER, siteConfig } from './config.js';
import { migrate, SCHEMA_VERSION } from './migrate.js';
import { updateApi, updatePage, updateNotice, noteVersionChange } from './updater.js';
import { VERSION } from './version.js';
import { recordError, errorNotice, errorsPage } from './errors.js';
import {
  h, loadSite, findCat, categoryName, stars, mbSubstr, excerpt, plainText, firstImageSrc, renderContent,
  nowKst, fmtDate, isoKst, getSetting, setSetting, randomHex,
  hashPassword, verifyPassword, readSession, makeSessionCookie, clearSessionCookie,
  csrfToken, csrfOk, sameOrigin, getCookie, normColor, colorField, DEFAULT_ACCENT,
  baseHeaders, upsertStmt, ipHash, TITLE_FONTS, HAND_FONTS, titleFontOf, subTabs,
  json, pageCsp,
} from './lib.js';
import { layout, titleFontClass } from './layout.js';
import { stripMetadata } from './strip.js';
import { profilePage as renderProfilePage, profileForm as renderProfileForm, profileSave as saveProfile } from './profile.js';
import {
  isNovelCat, countChars, nextEpisode, novelCategoryPage, seriesPage, episodeParts, seriesEdit,
} from './novel.js';
import {
  syncPostImages, forgetPostImages, imageVisibility, findUnusedImages, deleteImages, ensurePostImages, CLEAN_MIN_AGE_DAYS,
} from './images.js';
import {
  renderComments, handleComment, deleteCommentsOf, ensureCommentsTable,
  unseenComments, notifyHtml, markCommentsSeen,
} from './comments.js';

// 글쓰기 편집기 TinyMCE 6.8.4 (MIT). 외부 CDN 대신 사이트 안(public/vendor/tinymce)에 둔 사본을 씀
// → CDN 이 해킹돼도 관리자 화면에서 남의 스크립트가 돌지 않음. 필요한 플러그인·스킨만 복사해 둠
// 주소 끝의 ?v= 는 TinyMCE 버전: 사본을 새 버전으로 바꾸면 이 숫자도 바꿔야 브라우저가 예전 파일(30일 보관)을 버리고 새로 받음
const TINYMCE = '/vendor/tinymce/tinymce.min.js?v=6.8.4';
const MAX_CONTENT_BYTES = 1_900_000; // D1 한 칸 최대 2MB
const MAX_CATEGORIES = 30;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    category    TEXT    NOT NULL DEFAULT 'diary',
    title       TEXT    NOT NULL,
    content     TEXT    NOT NULL,
    excerpt     TEXT    NOT NULL DEFAULT '',
    thumb       TEXT,
    game_title  TEXT,
    platform    TEXT,
    playtime    TEXT,
    rating      INTEGER,
    is_private  INTEGER NOT NULL DEFAULT 0,
    views       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    series      TEXT,
    episode     INTEGER,
    char_count  INTEGER,
    body_text   TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_created ON posts (created_at)',
  'CREATE INDEX IF NOT EXISTS idx_cat_created ON posts (category, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_game ON posts (game_title)',
  // 소설 연재: 작품명(series)·화수(episode)·글자 수(char_count) + 작품 정보(줄거리·표지·연재 상태)
  'CREATE INDEX IF NOT EXISTS idx_series ON posts (category, series, episode)',
  `CREATE TABLE IF NOT EXISTS series_info (
    category TEXT NOT NULL, name TEXT NOT NULL,
    synopsis TEXT NOT NULL DEFAULT '', cover TEXT, status TEXT NOT NULL DEFAULT '연재중',
    PRIMARY KEY (category, name)
  )`,
  'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)',
];

// ---------- 응답 도우미 ----------
class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function htmlResponse(c, body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: baseHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      // 관리자 화면은 절대 캐시하지 않음
      'Cache-Control': c.session.admin ? 'no-store' : 'no-cache',
      'Content-Security-Policy': pageCsp(c.nonce),
      ...headers,
    }),
  });
}

function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: baseHeaders({ Location: location, 'Cache-Control': 'no-store', ...headers }) });
}

function isSecure(request) {
  return new URL(request.url).protocol === 'https:';
}

/**
 * 로그인·로그아웃 후 돌아갈 주소: 이 사이트 안의 주소(/로 시작)만 허용.
 * '//다른사이트', '/\다른사이트' 뿐 아니라 탭·줄바꿈 같은 보이지 않는 문자도 거부함
 * (브라우저는 주소 속 탭·줄바꿈을 지워 버려서 '/<탭>/다른사이트' 가 '//다른사이트' 로 바뀌어 다른 사이트로 넘어감)
 */
function safeNext(n) {
  return typeof n === 'string' && /^\/(?![/\\])[^\x00-\x1f\x7f]*$/.test(n) ? n : '/';
}

function requireAdmin(c) {
  if (!c.session.admin) {
    throw Object.assign(new HttpError(302, ''), { location: '/login?next=' + encodeURIComponent(c.url.pathname + c.url.search) });
  }
}

async function requireCsrf(c, token) {
  if (!(await csrfOk(c.session, token))) throw new HttpError(400, '잘못된 요청입니다. 페이지를 새로고침한 뒤 다시 시도하세요.');
}

function page(c, opts, body, status = 200) {
  return htmlResponse(c, layout(c, opts, body), status);
}

function notFound(c) {
  return page(c, { title: '글을 찾을 수 없습니다' },
    '<p class="empty">글이 없거나 비공개 글입니다. <a href="/list">목록으로</a></p>', 404);
}

const byteLen = (s) => new TextEncoder().encode(String(s)).length;
/** 글 작성 날짜 칸 값('YYYY-MM-DDTHH:MM')이 실제 있는 날짜·시각인지 (13월·2월 31일 같은 값은 거부 → 지금 시각으로) */
function validLocalDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d, hh, mi] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, hh, mi));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && t.getUTCHours() === hh && t.getUTCMinutes() === mi;
}

function tooLong(html) {
  return byteLen(html) > MAX_CONTENT_BYTES;
}

// D1 은 한 줄(글 하나)이 2MB 를 넘으면 저장하지 못함 → 본문 + 검색용 본문이 이 안에 들어가게
// (나머지 칸(제목·요약문 등)을 위해 50KB 남김). 넘치면 검색용 본문 뒷부분을 잘라 냄 (아주 긴 글은 뒷부분이 검색에서 빠짐)
const ROW_BUDGET = 1_950_000;
function fitSearchText(text, contentBytes) {
  const room = ROW_BUDGET - contentBytes;
  if (room <= 0) return '';
  const b = new TextEncoder().encode(text);
  if (b.length <= room) return text;
  return new TextDecoder().decode(b.subarray(0, room)).replace(/\uFFFD$/, ''); // 잘린 글자 조각은 버림
}
const TOO_LONG_MSG = '본문이 너무 깁니다 (최대 약 1.9MB). 본문에 직접 붙여넣은 이미지(data:)가 있다면 지우고 업로드 버튼으로 다시 넣어주세요.';

// ---------- 라우터 ----------
export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  // workers.dev 주소(기본 주소)로 들어오면 대표 도메인으로 영구 이동 — 주소 뒷부분은 그대로 유지
  const cfg = siteConfig(env); // config.js 기본값 + wrangler.toml [vars]
  if (cfg.canonicalHost && url.hostname.endsWith('.workers.dev')) {
    return new Response(null, {
      status: 301,
      // 브라우저가 이 이동을 기억하는 시간은 1시간만: 잘못 설정했다가 고쳐도 하루 동안 엉뚱한 곳으로 가지 않게
      headers: { Location: `https://${cfg.canonicalHost}${url.pathname}${url.search}`, 'Cache-Control': 'public, max-age=3600' },
    });
  }

  // nonce: 이 응답에 직접 넣는 스크립트에만 붙이는 일회용 표 (콘텐츠 보안 정책이 이 표가 있는 스크립트만 실행)
  const c = { request, env, ctx, url, cfg, site: null, session: { admin: false }, csrf: '', nonce: randomHex(16) };
  try {
    if (!env.DB) throw new HttpError(500, 'D1 데이터베이스가 연결되지 않았습니다. wrangler.toml 의 DB 바인딩을 확인하세요.');
    if (path.startsWith('/uploads/')) return await serveUpload(c, path);

    // 업데이트 요청(파일 올리기 등)은 CPU 를 아끼려고 사이트 설정 전체를 읽지 않음: 로그인 확인에 필요한 값만
    if (path.startsWith('/settings/update/')) {
      c.session = await readSession(request, await getSetting(env, 'secret'));
      return await updateApi(c, path.slice('/settings/update/'.length));
    }
    c.site = await loadSite(env);
    // 새 버전에서 DB 구조가 바뀌었으면 이미 설치한 DB 에도 적용 (설치 전이면 /install 에서 함)
    if (c.site.adminHash !== null && c.site.schemaVersion < SCHEMA_VERSION) await migrate(env, c.site.schemaVersion);
    // 지금 올라가 있는 코드 버전을 DB 에 적어 둠 → 원버튼 업데이트 뒤 예전 폴더로 직접 배포하려 하면 배포 전에 멈춤 (scripts/check-version.mjs)
    if (c.site.adminHash !== null && c.site.codeVersion !== VERSION) await noteVersionChange(env, c.site.codeVersion);
    c.assetVer = ASSET_VER;
    c.session = await readSession(request, c.site.secret);
    c.csrf = await csrfToken(c.session);
    // 왼쪽 메뉴의 카테고리별 글 수. 화면을 그리지 않는 주소(JSON·업로드·바로 다른 주소로 넘기는 것)는 건너뜀.
    // 못 읽어도(설치 전 등) 화면은 떠야 하므로 오류는 무시 → 숫자만 빠짐
    if (!/^\/(notifications\/seen|upload|logout|comment|delete|settings\/logout-all|settings\/password)$/.test(path)) {
      c.side = await sideCounts(c).catch(() => null);
    }
    const m = request.method;

    // 관리자가 화면을 열 때: 확인하지 않은 방문자 댓글이 있으면 오른쪽 위 알림
    if (c.session.admin && m === 'GET' && !/^\/(logout|install|upload)/.test(path)) {
      const n = await unseenComments(env);
      if (n) c.notify = notifyHtml(c, n);
      // 새 버전 알림 (GitHub 에는 12시간에 한 번만 물어봄. 업데이트 화면에서는 띄우지 않음)
      if (path !== '/settings/update') c.updateNotify = updateNotice(c);
      // 처리하지 못한 서버 오류가 있으면 알림 (오류 기록 화면에서는 띄우지 않음)
      if (path !== '/settings/errors') c.errorNotify = errorNotice(c);
    }

    switch (path) {
      case '/notifications/seen': return await markCommentsSeen(c);
      // 첫 페이지. 단 목록용 주소(/?cat= · /?q= · /?game= · /?page=)는 목록으로 열어 줌 (위쪽 카테고리 메뉴도 /?cat= 주소를 씀)
      case '/':           return LIST_PARAMS.some((k) => url.searchParams.has(k)) ? await listPage(c) : await homePage(c);
      case '/list':       return await listPage(c);
      case '/home/edit':  return m === 'POST' ? await homeSave(c) : await homeForm(c);
      case '/post':       return await postPage(c);
      case '/write':      return m === 'POST' ? await writeSave(c) : await writeForm(c);
      case '/upload':     return await uploadImage(c);
      case '/delete':     return await deletePost(c);
      case '/comment':    return await handleComment(c);
      case '/about':      return await profilePage(c);
      case '/about/edit': return m === 'POST' ? await profileSave(c) : await profileForm(c);
      case '/settings':   return m === 'POST' ? await settingsSave(c) : await settingsForm(c, null, [], url.searchParams.has('saved'));
      case '/settings/logout-all': return await logoutAllDevices(c);
      case '/settings/password': return await changePassword(c);
      case '/settings/images': return await cleanImages(c);
      case '/settings/update': requireAdmin(c); return await updatePage(c, page);
      case '/settings/errors': requireAdmin(c); return await errorsPage(c, page, redirect);
      case '/series/edit': return await seriesEdit(c, page, redirect, HttpError);
      case '/login':      return await login(c);
      case '/logout':     return await logout(c);
      case '/install':    return await install(c);
    }
    return notFound(c);
  } catch (e) {
    if (e instanceof HttpError && e.location) return redirect(e.location);
    const msg = String(e && e.message || e);
    if (/no such table/i.test(msg)) {
      return htmlResponse(c, errorPage('데이터베이스 테이블이 없습니다. 처음이라면 <a href="/install">/install</a> 에 접속해 설치를 마치세요.'), 500);
    }
    if (e instanceof HttpError) return htmlResponse(c, errorPage(h(msg)), e.status);
    console.error(e && e.stack || e);
    // 관리자에게 알릴 수 있게 기록 (응답은 기다리지 않고 바로 보냄)
    const rec = recordError(env, url, e);
    if (ctx && ctx.waitUntil) ctx.waitUntil(rec); else await rec;
    return htmlResponse(c, errorPage('잠시 후 다시 시도하세요. 계속되면 Cloudflare 대시보드의 로그(Workers 및 Pages → 이 사이트 → 로그)를 확인하세요.'), 500);
  }
}

function errorPage(msgHtml) {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<div style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 16px;line-height:1.7">' +
    `<h2>오류가 발생했습니다</h2><p>${msgHtml}</p></div>`;
}

// ---------- 왼쪽 메뉴: 카테고리별 글 수 ----------
/**
 * { counts: {[카테고리 키 | '']: 글 수} } — '' = "전체" 수 (목록과 같은 기준: 소설 카테고리 제외).
 * 소설 카테고리는 회차 수. 방문자에게는 비공개 글을 세지 않음 (목록에 보이는 수와 같게). 쿼리 하나로 끝냄
 */
async function sideCounts(c) {
  const { results } = await c.env.DB.prepare('SELECT category, is_private, COUNT(*) AS n FROM posts GROUP BY category, is_private').all();
  const shown = {};
  for (const r of results) if (c.session.admin || !r.is_private) shown[r.category] = (shown[r.category] || 0) + r.n;
  const counts = { '': 0 };
  for (const cat of c.site.categories) {
    counts[cat.key] = shown[cat.key] || 0;
    if (!cat.novel) counts[''] += counts[cat.key];
  }
  return { counts };
}

/** 본문에 편집기의 "명조(Noto Serif KR)" 글꼴을 쓴 곳이 있는지 → 있을 때만 그 글꼴을 불러옴 */
const usesSerif = (html) => /Noto Serif KR/i.test(String(html));

// ---------- 첫 페이지 ----------
// 헤더의 사이트 이름을 누르면 오는 곳. 관리자가 "첫 페이지 편집"에서 에디터로 쓴 내용을 그대로 보여 줌.
// 아직 아무것도 쓰지 않았으면 방문자에게는 빈 페이지, 관리자에게는 편집 안내가 나옴.
// 내용은 settings 의 home_html 에 저장 (용량이 클 수 있어 매 요청 읽는 loadSite 에서는 빼고, 여기서만 읽음)
const HOME_KEY = 'home_html';

async function homePage(c) {
  const html = String((await getSetting(c.env, HOME_KEY)) || '');
  const empty = !html.replace(/<(?!img|iframe|video|hr)[^>]*>|&nbsp;|\s/gi, '');
  const admin = c.session.admin;
  const tools = admin
    ? `<p class="home-tools"><a class="btn sm" href="/home/edit">첫 페이지 편집</a></p>`
    : '';
  const body = empty
    ? (admin ? `${tools}<p class="empty">아직 첫 페이지에 쓴 내용이 없습니다. 방문자에게는 빈 페이지로 보입니다.<br>
        <b>첫 페이지 편집</b>을 눌러 글처럼 자유롭게 꾸며 보세요. 전체 글 목록은 왼쪽 메뉴의 <b>${h(c.site.allLabel)}</b>에 있습니다.</p>` : '')
    : `${tools}<article class="home-page"><div class="entry">${renderContent(html)}</div></article>`;
  return page(c, { title: '', bodyClass: 'page-home', serifFont: usesSerif(html) }, body);
}

async function homeForm(c, draft = null, errors = []) {
  requireAdmin(c);
  const content = draft ?? String((await getSetting(c.env, HOME_KEY)) || '');
  const body = `<form id="write-form" method="post" action="/home/edit" autocomplete="off"
      ${editorFormAttrs(c, 'site-draft-home')}>
  <input type="hidden" name="csrf" value="${h(c.csrf)}">
  <input type="hidden" name="content" id="content-field" value="${h(content)}">
  <h1 class="home-edit-title">첫 페이지 편집</h1>
  <p class="hint">여기에 쓴 내용이 사이트 첫 페이지(헤더의 사이트 이름을 누르면 오는 곳)에 그대로 나옵니다. 글쓰기와 같은 에디터라 사진·영상·표·접기도 넣을 수 있어요. 모두 지우고 저장하면 빈 페이지가 됩니다.</p>
  ${errors.map((e) => `<p class="error">${h(e)}</p>`).join('')}

  ${editorBlock(content)}

  <div class="write-bar">
    <div class="opts">
      ${IMG_MODE_SELECT}
    </div>
    <div class="actions">
      <span id="upload-status" class="upload-status" aria-live="polite"></span>
      <a class="btn" href="/">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </div>
</form>`;
  return page(c, {
    title: '첫 페이지 편집', noIndex: true, bodyClass: 'page-write', mainClass: 'container wide',
    extraScripts: editorScripts(),
  }, body);
}

async function homeSave(c) {
  requireAdmin(c);
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  const content = String(f.get('content') ?? '');
  if (tooLong(content)) return homeForm(c, content, [TOO_LONG_MSG]);
  await setSetting(c.env, HOME_KEY, content);
  return redirect('/');
}

// ---------- 글 목록 ----------
// /list = 전체 글 목록 (+ ?cat= · ?q= · ?game= · ?series= · ?page=)
const LIST_PARAMS = ['cat', 'q', 'game', 'series', 'page'];

// 글 보기·수정에서 읽는 칸 (검색용 본문 body_text 는 커서 빼고 읽음)
const POST_COLS = 'id, category, title, content, excerpt, thumb, game_title, platform, playtime, rating, is_private, views, created_at, updated_at, series, episode, char_count';

// ---------- 검색용 본문 (posts.body_text) ----------
// 본문 HTML 에서 태그를 걷어 낸 글자만 따로 저장해 두고 검색은 이것으로 함 (태그 이름·속성값이 검색에 걸리지 않게).
// 칸은 DB 구조 변경 1번(migrate.js)이 만들고, 예전 글은 검색할 때마다 조금씩 채움
/** 검색용 본문이 아직 없는 예전 글을 몇 개씩 채움. 무료 요금제 CPU 한도(요청당 10ms) 안에 들도록
 *  본문 5만 자 이하인 글만 한 번에 3개씩. 그보다 긴 글은 본문 HTML 로 계속 찾아지고, 다시 저장하면 채워짐.
 *  다 채운 것을 확인하면 그 뒤로는 확인하지 않음 (새 글은 저장할 때 채우므로 다시 빌 일이 없음) */
let bodyTextFilled = false;
async function fillBodyText(env, n = 3) {
  if (bodyTextFilled) return;
  const { results } = await env.DB.prepare('SELECT id, content FROM posts WHERE body_text IS NULL AND length(content) <= 50000 LIMIT ?').bind(n).all();
  if (results.length) {
    await env.DB.batch(results.map((r) => env.DB.prepare('UPDATE posts SET body_text = ? WHERE id = ?').bind(plainText(r.content), r.id)));
  }
  if (results.length < n) bodyTextFilled = true;
}

/** 글자 속 검색어를 <mark> 로 강조 (글자는 모두 이스케이프) */
function markQuery(text, q) {
  const t = String(text ?? '');
  const lt = t.toLowerCase();
  const lq = q.toLowerCase();
  if (!lq || lt.length !== t.length) return h(t);
  let out = '';
  let i = 0;
  let j;
  while ((j = lt.indexOf(lq, i)) >= 0) {
    out += h(t.slice(i, j)) + '<mark>' + h(t.slice(j, j + lq.length)) + '</mark>';
    i = j + lq.length;
  }
  return out + h(t.slice(i));
}

async function listPage(c) {
  const p = c.url.searchParams;
  let cat = p.get('cat') || '';
  if (!findCat(c.site, cat)) cat = '';
  const q = mbSubstr((p.get('q') || '').trim(), 100); // 검색어는 100자까지 (너무 긴 검색어로 쿼리가 무거워지지 않게)
  const game = (p.get('game') || '').trim();
  let pageNo = Math.max(1, parseInt(p.get('page'), 10) || 1);
  // 소설 연재 카테고리: 작품 목록 / 작품 목차 화면 (검색 중일 때는 일반 목록)
  if (cat && !q && !game && isNovelCat(c.site, cat)) {
    const series = (p.get('series') || '').trim();
    return series ? seriesPage(c, cat, series, page) : novelCategoryPage(c, cat, page);
  }
  // "전체" 목록에서 연 글은 이전/다음 글도 전체 글 사이에서 이동
  const fromAllList = !cat && !q && !game;

  const where = [];
  const params = [];
  if (!c.session.admin) where.push('is_private = 0');
  // "전체" 목록에는 소설 연재 카테고리 글을 넣지 않음 (검색 결과에는 넣음)
  if (!cat && !q) {
    const novelKeys = c.site.categories.filter((x) => x.novel).map((x) => x.key);
    if (novelKeys.length) { where.push(`category NOT IN (${novelKeys.map(() => '?').join(', ')})`); params.push(...novelKeys); }
  }
  if (cat)  { where.push('category = ?');   params.push(cat); }
  if (game) { where.push('game_title = ?'); params.push(game); }
  if (q) {
    await fillBodyText(c.env);
    // 제목 + 검색용 본문(태그 뺀 글자). 아직 검색용 본문이 없는 예전 글은 본문 HTML 로 찾음.
    // LIKE 대신 instr 를 씀: D1 은 LIKE 패턴을 50바이트(한글 약 16자)까지만 받아서 긴 검색어는 오류가 남.
    // lower() 는 영문만 대소문자를 무시 (LIKE 와 같은 동작)
    where.push('(instr(lower(title), lower(?)) > 0 OR instr(lower(body_text), lower(?)) > 0 OR (body_text IS NULL AND instr(lower(content), lower(?)) > 0))');
    params.push(q, q, q);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM posts ${w}`).bind(...params).first()).n;
  const per = c.cfg.postsPerPage;
  const pages = Math.max(1, Math.ceil(total / per));
  pageNo = Math.min(pageNo, pages);
  // 글마다 조회수·댓글 수(삭제된 댓글 제외)도 함께.
  // 검색 중이면 본문에서 검색어가 처음 나온 곳부터(앞 15자 포함) 150자(snip)도 함께 → 목록 미리보기에 글 앞부분 대신 보여 줌
  const snipCols = q ? `, CASE WHEN instr(lower(body_text), lower(?)) > 0
         THEN substr(body_text, max(1, instr(lower(body_text), lower(?)) - 15), 150) END AS snip,
       max(1, instr(lower(body_text), lower(?)) - 15) AS snip_from, length(body_text) AS body_len` : '';
  const { results: posts } = await c.env.DB.prepare(`SELECT id, category, title, excerpt, thumb, game_title, platform, is_private, created_at, views, series,
       (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = posts.id AND cm.is_deleted = 0) AS cmt_count${snipCols}
     FROM posts ${w} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...(q ? [q, q, q] : []), ...params, per, (pageNo - 1) * per).all();
  // 미리보기 HTML: 검색 중이면 검색어가 나온 문장(앞뒤가 잘렸으면 …, 검색어는 강조). 본문에 없으면(제목에서만 찾음) 원래 요약문
  const previewOf = (r) => {
    if (r.snip == null) return r.excerpt === '' ? '' : (q ? markQuery(r.excerpt, q) : h(r.excerpt));
    const more = r.snip_from - 1 + Array.from(r.snip).length < r.body_len;
    return (r.snip_from > 1 ? '…' : '') + markQuery(r.snip, q) + (more ? '…' : '');
  };

  const pageLink = (n) => {
    const qs = new URLSearchParams(p);
    qs.set('page', String(n));
    return '/list?' + qs.toString();
  };

  let heading;
  if (q) heading = `‘${q}’ 검색 결과`;
  else if (game) heading = game;
  else if (cat) heading = categoryName(c.site, cat);
  else heading = c.site.allLabel; // 설정의 "전체 글 메뉴 이름" 그대로 (기본 '전체')

  let body = `<div class="list-head">
  <h1>${h(heading)}</h1>
  <span class="count">${total.toLocaleString('ko-KR')}</span>
</div>
`;
  if (!posts.length) {
    body += `<p class="empty">아직 글이 없습니다.${c.session.admin ? ` <a href="/write${cat ? '?cat=' + encodeURIComponent(cat) : ''}">첫 글 쓰기</a>` : ''}</p>`;
  } else {
    body += '<ul class="post-list">\n' + posts.map((r) => { const ex = previewOf(r); return `  <li class="post-item">
    <a class="item-link" href="/post?id=${r.id}${fromAllList ? '&list=all' : ''}">
      <div class="txt">
        <span class="cat">${h(categoryName(c.site, r.category))}${r.series && isNovelCat(c.site, r.category) ? ` · ${h(r.series)}` : ''}</span>
        <h2 class="title">${r.is_private ? '<span class="lock" title="비공개">🔒</span>' : ''}${q ? markQuery(r.title, q) : h(r.title)}${r.cmt_count ? `<span class="cmt-n" aria-label="댓글 ${r.cmt_count}개">${r.cmt_count}</span>` : ''}</h2>
        ${ex ? `<p class="ex">${ex}</p>` : ''}
        <span class="meta"><span>${h(fmtDate(r.created_at, false))}</span><span>Hit ${(parseInt(r.views, 10) || 0).toLocaleString('ko-KR')}</span></span>
      </div>
      ${r.thumb ? `<img class="thumb" src="${h(r.thumb)}" alt="" loading="lazy" decoding="async">` : ''}
    </a>
  </li>`; }).join('\n') + '\n</ul>\n';

    if (pages > 1) {
      let start = Math.max(1, pageNo - 2);
      const end = Math.min(pages, start + 4);
      start = Math.max(1, end - 4);
      let nav = '<nav class="paging" aria-label="페이지">';
      if (pageNo > 1) nav += `<a class="prev" href="${h(pageLink(pageNo - 1))}">‹ 이전</a>`;
      for (let i = start; i <= end; i++) nav += `<a href="${h(pageLink(i))}" class="${i === pageNo ? 'on' : ''}">${i}</a>`;
      if (pageNo < pages) nav += `<a class="next" href="${h(pageLink(pageNo + 1))}">다음 ›</a>`;
      body += nav + '</nav>';
    }
  }

  // 왼쪽 메뉴의 현재 카테고리 표시: 검색 중이면 없음.
  // 게임 이름으로 모은 목록은 그 글들이 모두 한 카테고리(예: 게임)에 있으면 그 카테고리에 밑줄.
  // 여러 카테고리에 걸쳐 있으면 어느 하나를 고를 수 없으니 밑줄 없음
  let activeCat = q ? null : cat;
  if (game && !q && !cat) {
    activeCat = null; // ('' 이면 "전체"에 밑줄이 생기므로)
    if (total) {
      const { results: cats } = await c.env.DB.prepare(`SELECT DISTINCT category FROM posts ${w} LIMIT 2`).bind(...params).all();
      if (cats.length === 1) activeCat = cats[0].category;
    }
  }
  return page(c, { title: heading, activeCat }, body);
}

// ---------- 글 보기 ----------
async function postPage(c) {
  const id = parseInt(c.url.searchParams.get('id'), 10) || 0;
  const post = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
  if (!post || (post.is_private && !c.session.admin)) return notFound(c);

  // 이전/다음 글: "전체" 목록에서 들어왔으면(list=all) 모든 글 사이에서,
  // 그 밖에는(카테고리 목록·검색·직접 링크) 같은 카테고리 글끼리만 이동
  const fromAll = c.url.searchParams.get('list') === 'all';
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  // "전체" 기준 이동에서도 소설 연재 글은 건너뜀
  const novelKeys = c.site.categories.filter((x) => x.novel).map((x) => x.key);
  const scope = fromAll
    ? (novelKeys.length ? `AND category NOT IN (${novelKeys.map(() => '?').join(', ')})` : '')
    : 'AND category = ?';
  const scopeArgs = fromAll ? novelKeys : [post.category];
  const prev = await c.env.DB.prepare(`SELECT id, title FROM posts
      WHERE (created_at < ? OR (created_at = ? AND id < ?)) ${vis} ${scope}
      ORDER BY created_at DESC, id DESC LIMIT 1`).bind(post.created_at, post.created_at, post.id, ...scopeArgs).first();
  const next = await c.env.DB.prepare(`SELECT id, title FROM posts
      WHERE (created_at > ? OR (created_at = ? AND id > ?)) ${vis} ${scope}
      ORDER BY created_at ASC, id ASC LIMIT 1`).bind(post.created_at, post.created_at, post.id, ...scopeArgs).first();
  const navSuffix = fromAll ? '&list=all' : '';

  // ---------- 조회수 ----------
  // 관리자 본인과 검색 로봇은 세지 않고, 같은 브라우저에서 24시간 안에 다시 열면 한 번만 셈
  let views = parseInt(post.views, 10) || 0;
  let seenCookie = null;
  const seen = (getCookie(c.request, 'site_seen') || '').split('.').filter((x) => /^\d+$/.test(x));
  const ua = c.request.headers.get('User-Agent') || '';
  if (!c.session.admin && !NOT_A_VISITOR.test(ua) && ua.length >= 10 && !seen.includes(String(post.id))) {
    await countView(c.env, post.id);
    views += 1;
    seen.push(String(post.id));
    seenCookie = `site_seen=${seen.slice(-50).join('.')}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${isSecure(c.request) ? '; Secure' : ''}`;
  }

  const isGame = post.game_title || post.platform || post.playtime || post.rating;
  const catUrl = '/?cat=' + encodeURIComponent(post.category);
  const catName = categoryName(c.site, post.category);

  // 관리자용 수정·삭제 (일반 글·소설 회차 공통)
  const adminLinks = c.session.admin ? `
        <span class="admin-links">
          <a href="/write?id=${post.id}">수정</a>
          <form method="post" action="/delete" data-confirm="이 글을 삭제할까요? 되돌릴 수 없습니다.">
            <input type="hidden" name="csrf" value="${h(c.csrf)}">
            <input type="hidden" name="id" value="${post.id}">
            <button type="submit" class="link-btn">삭제</button>
          </form>
        </span>` : '';

  // ---------- 소설 연재 카테고리: 읽기 화면 ----------
  if (isNovelCat(c.site, post.category)) {
    const np = await episodeParts(c, post);
    const nbody = `<article class="post nv-read" data-series-key="${h(np.seriesKey)}" data-post-id="${post.id}" data-ep-label="${h(np.epLabel)}" data-title="${h(post.title)}">
  <header class="post-head">
    ${np.head}
    <h1 class="post-title">${post.is_private ? '<span class="lock" title="비공개">🔒</span>' : ''}${h(post.title)}</h1>
    <div class="post-meta">
      <span class="date-hit"><time datetime="${h(isoKst(post.created_at))}">${h(fmtDate(post.created_at))}</time><span>${np.chars.toLocaleString('ko-KR')}자</span><span>Hit ${views.toLocaleString('ko-KR')}</span></span>${adminLinks}
      ${np.fontTools}
    </div>
  </header>
  <div class="entry nv-entry">
    ${renderContent(post.content)}
  </div>
</article>
${np.nav}
${await renderComments(c, post, `/post?id=${post.id}`)}`;
    return htmlResponse(c, layout(c, {
      title: (post.series ? `${post.series} - ` : '') + post.title, desc: post.excerpt, noIndex: !!post.is_private,
      writeCat: post.category, activeCat: fromAll ? '' : post.category, bodyClass: 'novel', ogType: 'article', ogImage: ogImageFor(post),
      serifFont: usesSerif(post.content),
      extraScripts: `<script src="/assets/comments.js?v=${ASSET_VER}"></script>\n<script src="/assets/novel.js?v=${ASSET_VER}"></script>`,
    }, nbody), 200, seenCookie ? { 'Set-Cookie': seenCookie } : {});
  }

  let card = '';
  if (isGame) {
    card = '<dl class="game-card">';
    if (post.game_title) card += `<div><dt>게임</dt><dd><a href="/?game=${encodeURIComponent(post.game_title)}">${h(post.game_title)}</a></dd></div>`;
    if (post.platform) card += `<div><dt>플랫폼</dt><dd>${h(post.platform)}</dd></div>`;
    if (post.playtime) card += `<div><dt>플레이</dt><dd>${h(post.playtime)}</dd></div>`;
    if (post.rating) card += `<div><dt>평점</dt><dd class="stars" aria-label="5점 만점에 ${post.rating}점">${stars(post.rating)}</dd></div>`;
    card += '</dl>';
  }

  const body = `<article class="post">
  <header class="post-head">
    <a class="cat" href="${h(catUrl)}">${h(catName)}</a>
    <h1 class="post-title">${post.is_private ? '<span class="lock" title="비공개">🔒</span>' : ''}${h(post.title)}</h1>
    <div class="post-meta">
      <span class="date-hit"><time datetime="${h(isoKst(post.created_at))}">${h(fmtDate(post.created_at))}</time><span>Hit ${views.toLocaleString('ko-KR')}</span></span>${adminLinks}
    </div>
  </header>
  ${card}
  <div class="entry">
    ${renderContent(post.content)}
  </div>
</article>

${await renderComments(c, post, `/post?id=${post.id}${navSuffix}`)}

<nav class="post-nav">
  ${next ? `<a class="newer" href="/post?id=${next.id}${navSuffix}"><span>다음 글</span>${h(next.title)}</a>` : ''}
  ${prev ? `<a class="older" href="/post?id=${prev.id}${navSuffix}"><span>이전 글</span>${h(prev.title)}</a>` : ''}
</nav>
<p class="back"><a href="${h(fromAll ? '/list' : catUrl)}">‹ 목록</a></p>`;

  return htmlResponse(c, layout(c, {
    title: post.title, desc: post.excerpt, noIndex: !!post.is_private, writeCat: post.category,
    // 상단 메뉴 강조: "전체" 목록에서 들어온 글(list=all)이면 "전체", 아니면 이 글의 카테고리
    activeCat: fromAll ? '' : post.category,
    ogType: 'article', ogImage: ogImageFor(post), serifFont: usesSerif(post.content),
    extraScripts: `<script src="/assets/comments.js?v=${ASSET_VER}"></script>`,
  }, body), 200, seenCookie ? { 'Set-Cookie': seenCookie } : {});
}

/**
 * 링크 미리보기 대표 사진: JPEG 썸네일이 있으면 그것(카카오톡 등은 WebP를 못 읽는 경우가 있음),
 * 없으면 본문 첫 사진. 비공개 글은 사진을 내보내지 않음.
 */
function ogImageFor(post) {
  if (post.is_private) return null;
  const okType = (s) => s && /\.(jpe?g|png|gif)(\?|$)/i.test(s) && /^(https?:\/\/|\/uploads\/)/.test(s);
  if (okType(post.thumb)) return post.thumb;
  const first = firstImageSrc(post.content);
  if (okType(first)) return first;
  return null; // WebP뿐이면 대표 사진 없음 (WebP를 못 읽는 미리보기가 있어서) → 미리보기는 제목·설명만
}

// 조회수에서 뺄 접속: 검색·미리보기 로봇, 명령줄·프로그램용 접속 도구, 화면 없는 브라우저
const NOT_A_VISITOR = new RegExp([
  'bot', 'crawl', 'spider', 'slurp', 'preview', 'facebookexternalhit', 'scrap', 'fetch', 'monitor', 'check',
  'curl', 'wget', 'python', 'httpie', 'httpclient', 'okhttp', 'java/', 'go-http', 'libwww', 'perl', 'ruby', 'php/',
  'axios', 'node', 'undici', 'postman', 'insomnia', 'powershell', 'headless', 'phantomjs', 'lighthouse', 'pagespeed',
].join('|'), 'i');

/** 조회수 +1 */
async function countView(env, id) {
  await env.DB.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').bind(id).run();
}

// ---------- 에디터 (글쓰기·프로필 공통) ----------
function editorScripts() {
  return `<script src="${TINYMCE}"></script>\n<script src="/assets/editor.js?v=${ASSET_VER}"></script>`;
}

function editorBlock(content) {
  return `<div class="editor-tabs" role="tablist">
    <button type="button" class="on" data-mode="visual" role="tab">기본 편집</button>
    <button type="button" data-mode="html" role="tab">HTML</button>
    <span class="tab-help">사진은 끌어다 놓거나 붙여넣기, 또는 <b>사진 여러 장</b> 버튼</span>
  </div>
  <div class="editor-wrap">
    <textarea id="editor-area">${h(content)}</textarea>
    <textarea id="html-source" class="html-source" spellcheck="false" hidden aria-label="HTML 소스"></textarea>
  </div>`;
}

const IMG_MODE_SELECT = `<label title="큰 스크린샷을 업로드 전에 브라우저에서 변환합니다">이미지
        <select id="img-mode">
          <option value="webp">WebP 변환 (해상도 유지·권장)</option>
          <option value="2560">WebP · 최대 가로 2560px</option>
          <option value="1920">WebP · 최대 가로 1920px</option>
          <option value="original">원본 그대로</option>
        </select>
      </label>`;

function editorFormAttrs(c, draftKey) {
  return `data-csrf="${h(c.csrf)}"
      data-upload="/upload"
      data-maxmb="${c.cfg.maxUploadMb}"
      data-thumb="${THUMB_WIDTH}"
      data-draft-key="${h(draftKey)}"
      data-content-css="/assets/entry.css?v=${ASSET_VER}"`;
}

// ---------- 글쓰기 / 수정 ----------
function emptyPost(c, cat) {
  return {
    category: findCat(c.site, cat) ? cat : c.site.categories[0].key, title: '', content: '',
    game_title: '', platform: '', playtime: '', rating: null, is_private: 0, created_at: nowKst(),
    series: '', episode: null,
  };
}

async function loadPost(c, id) {
  const row = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, '글이 없습니다.');
  return row;
}

async function writeForm(c, post = null, errors = []) {
  requireAdmin(c);
  const id = parseInt(c.url.searchParams.get('id'), 10) || 0;
  if (!post) post = id ? await loadPost(c, id) : emptyPost(c, c.url.searchParams.get('cat'));

  const { results: games } = await c.env.DB.prepare(
    "SELECT DISTINCT game_title FROM posts WHERE game_title IS NOT NULL AND game_title <> '' ORDER BY game_title").all();

  const cats = c.site.categories.slice();
  // 지금은 없는 카테고리의 글을 수정할 때도 원래 값이 보이도록
  if (!findCat(c.site, post.category)) cats.push({ key: post.category, name: post.category + ' (삭제된 카테고리)', game: false });
  const catOpts = cats.map((x) =>
    `<option value="${h(x.key)}" ${post.category === x.key ? 'selected' : ''}>${h(x.name)}</option>`).join('');
  const gameCats = c.site.categories.filter((x) => x.game).map((x) => x.key);
  const novelCats = c.site.categories.filter((x) => x.novel).map((x) => x.key);
  // 작품 목록에서 "다음 화 쓰기"로 왔으면 작품명 미리 채움
  if (!id && !post.series && c.url.searchParams.get('series')) post.series = mbSubstr(c.url.searchParams.get('series'), 100);
  const { results: seriesList } = await c.env.DB.prepare(
    "SELECT DISTINCT series FROM posts WHERE series IS NOT NULL AND series <> '' ORDER BY series").all();

  let ratingOpts = '<option value="0">없음</option>';
  for (let i = 5; i >= 1; i--) ratingOpts += `<option value="${i}" ${parseInt(post.rating, 10) === i ? 'selected' : ''}>${stars(i)}</option>`;
  const dtLocal = String(post.created_at).slice(0, 16).replace(' ', 'T');

  const body = `<form id="write-form" method="post" action="/write${id ? '?id=' + id : ''}" autocomplete="off"
      ${editorFormAttrs(c, 'site-draft-' + (id || 'new'))}
      data-game-cats="${h(JSON.stringify(gameCats))}"
      data-novel-cats="${h(JSON.stringify(novelCats))}">
  <input type="hidden" name="csrf" value="${h(c.csrf)}">
  <input type="hidden" name="content" id="content-field" value="${h(post.content)}">

  ${errors.map((e) => `<p class="error">${h(e)}</p>`).join('')}

  <div class="write-top">
    <select name="category" id="category" aria-label="카테고리">${catOpts}</select>
    <input type="text" name="title" class="title-input" placeholder="제목을 입력하세요" value="${h(post.title)}" required maxlength="255">
  </div>

  <fieldset id="novel-fields" class="game-fields novel-fields">
    <legend>연재 정보</legend>
    <label>작품명<input type="text" name="series" value="${h(post.series || '')}" list="series-list" maxlength="100"></label>
    <label>화수<input type="number" name="episode" value="${post.episode != null ? h(post.episode) : ''}" min="0" max="99999" placeholder="비우면 자동 (다음 화)"></label>
    <datalist id="series-list">${seriesList.map((s) => `<option value="${h(s.series)}">`).join('')}</datalist>
  </fieldset>

  <fieldset id="game-fields" class="game-fields">
    <legend>게임 정보</legend>
    <label>게임명<input type="text" name="game_title" value="${h(post.game_title)}" list="game-list"></label>
    <label>플랫폼<input type="text" name="platform" value="${h(post.platform)}" placeholder="PC / PS5 / Switch"></label>
    <label>플레이 시간·진행도<input type="text" name="playtime" value="${h(post.playtime)}" placeholder="예: 32시간, 2회차"></label>
    <label>평점
      <select name="rating">${ratingOpts}</select>
    </label>
    <datalist id="game-list">${games.map((g) => `<option value="${h(g.game_title)}">`).join('')}</datalist>
  </fieldset>

  ${editorBlock(post.content)}

  <div class="write-bar">
    <div class="opts">
      ${IMG_MODE_SELECT}
      <label>작성일 <input type="datetime-local" name="created_at" value="${h(dtLocal)}"></label>
      <label class="check"><input type="checkbox" name="is_private" value="1" ${post.is_private ? 'checked' : ''}> 비공개</label>
    </div>
    <div class="actions">
      <span id="upload-status" class="upload-status" aria-live="polite"></span>
      <a class="btn" href="${id ? '/post?id=' + id : '/list'}">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </div>
</form>`;

  return page(c, {
    title: id ? '글 수정' : '새 글', noIndex: true, bodyClass: 'page-write', mainClass: 'container wide',
    extraScripts: editorScripts(),
  }, body);
}

/** 본문 첫 이미지 → 목록 썸네일 (R2에 _t 파일이 있으면 그것을 사용) */
async function findThumb(env, html) {
  const src = firstImageSrc(html);
  if (!src) return null;
  if (src.startsWith('/uploads/')) {
    const key = src.slice('/uploads/'.length);
    for (const suffix of ['_t.webp', '_t.jpg']) {
      const cand = key.replace(/\.[a-z0-9]+$/i, suffix);
      if (cand !== key && await env.BUCKET.head(cand)) return '/uploads/' + cand;
    }
  }
  return mbSubstr(src, 500);
}

async function writeSave(c) {
  requireAdmin(c);
  const id = parseInt(c.url.searchParams.get('id'), 10) || 0;
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  const old = id ? await loadPost(c, id) : null;

  const s = (k, max) => mbSubstr(String(f.get(k) ?? '').trim(), max);
  let category = String(f.get('category') ?? '');
  // 존재하는 카테고리이거나, 수정 중인 글의 원래 카테고리만 허용
  if (!findCat(c.site, category) && !(old && old.category === category)) category = c.site.categories[0].key;
  const isGame = !!(findCat(c.site, category) || {}).game;
  const rating = parseInt(f.get('rating'), 10) || 0;
  const dt = String(f.get('created_at') ?? '');
  const data = {
    category,
    title: s('title', 255),
    content: String(f.get('content') ?? ''),
    game_title: isGame ? (s('game_title', 255) || null) : null,
    platform: isGame ? (s('platform', 100) || null) : null,
    playtime: isGame ? (s('playtime', 100) || null) : null,
    rating: isGame && rating >= 1 && rating <= 5 ? rating : null,
    is_private: f.get('is_private') ? 1 : 0,
    created_at: validLocalDateTime(dt) ? dt.replace('T', ' ') + ':00' : nowKst(),
  };
  // 소설 연재 카테고리: 작품명 + 화수(비우면 그 작품의 다음 화)
  const isNovel = isNovelCat(c.site, category);
  data.series = isNovel ? (s('series', 100).replace(/\s+/g, ' ') || null) : null;
  const epIn = String(f.get('episode') ?? '').trim();
  data.episode = isNovel && /^\d{1,5}$/.test(epIn) ? parseInt(epIn, 10) : null;

  const errors = [];
  if (data.title === '') errors.push('제목을 입력하세요.');
  if (isNovel && !data.series) errors.push('연재 카테고리는 작품명을 입력하세요.');
  const contentBytes = byteLen(data.content);
  if (contentBytes > MAX_CONTENT_BYTES) errors.push(TOO_LONG_MSG);
  if (errors.length) return writeForm(c, { ...(old || emptyPost(c, category)), ...data }, errors);

  if (isNovel && data.episode == null) data.episode = await nextEpisode(c.env, category, data.series, id);
  data.char_count = countChars(data.content);
  // 태그를 뺀 글자는 한 번만 만들어 요약문과 검색용 본문에 같이 씀
  const text = plainText(data.content);
  data.excerpt = excerpt(text, 200);
  data.body_text = fitSearchText(text, contentBytes);
  data.thumb = await findThumb(c.env, data.content);
  data.updated_at = nowKst();
  const cols = Object.keys(data);
  const vals = Object.values(data);
  let newId = id;
  if (id) {
    await c.env.DB.prepare(`UPDATE posts SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...vals, id).run();
  } else {
    const r = await c.env.DB.prepare(`INSERT INTO posts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals).run();
    newId = r.meta.last_row_id;
  }
  // 이 글이 쓰는 이미지 기록 (비공개 글 사진 보호·안 쓰는 사진 정리용)
  await syncPostImages(c.env, newId, data.content, data.thumb, data.is_private);
  return redirect(`/post?id=${newId}&saved=1`);
}

// ---------- 삭제 ----------
async function deletePost(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/list');
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  const delId = parseInt(f.get('id'), 10) || 0;
  await c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(delId).run();
  await deleteCommentsOf(c.env, delId);
  await forgetPostImages(c.env, delId);
  // 참고: 본문에 쓰였던 이미지는 R2에 그대로 남습니다.
  return redirect('/list');
}

// ---------- 프로필: 실제 내용은 profile.js ----------
const profileHelpers = {
  page, notFound, redirect, upsert: upsertStmt,
  badRequest: () => { throw new HttpError(400, '잘못된 요청입니다. 페이지를 새로고침한 뒤 다시 시도하세요.'); },
};
async function profilePage(c) {
  return renderProfilePage(c, profileHelpers);
}
async function profileForm(c) {
  requireAdmin(c);
  return renderProfileForm(c, profileHelpers);
}
async function profileSave(c) {
  requireAdmin(c);
  return saveProfile(c, profileHelpers);
}

// ---------- 사이트 설정 ----------
async function postCounts(env) {
  const { results } = await env.DB.prepare('SELECT category, COUNT(*) AS n FROM posts GROUP BY category').all();
  return Object.fromEntries(results.map((r) => [r.category, r.n]));
}

// 설정 화면의 탭 (주소 #design 처럼 열 수 있음)
const SETTINGS_TABS = [['design', '디자인'], ['profile', '프로필'], ['category', '카테고리'], ['manage', '관리']];
// 설정 → 디자인 탭의 소분류
const DESIGN_SUBS = [['sitename', '사이트 이름'], ['corner', '모서리 장식'], ['favicon', '파비콘'], ['accent', '포인트 색상']];
// 설정 → 관리 탭의 소분류
const MANAGE_SUBS = [['images', '사진 정리'], ['security', '보안'], ['update', '업데이트']];

async function settingsForm(c, form = null, errors = [], saved = false) {
  requireAdmin(c);
  const counts = await postCounts(c.env);
  const s = form || {
    // 사이트 제목: 아직 정하지 않았으면 입력란을 비워 둠 (임시 이름(config.js 의 DEFAULT_SITE.title)을 예시처럼 채우지 않게)
    title: c.site.titleSaved ? c.site.title : '', desc: c.site.desc, allLabel: c.site.allLabel,
    profileLabel: c.site.profileLabel, profileEnabled: c.site.profileEnabled, categories: c.site.categories,
    favicon: c.site.favicon,
    titleAlign: c.site.titleAlign, titleFont: c.site.titleFont, titleBold: c.site.titleBold,
    titleWave: c.site.titleWave, titleWaveColor: c.site.titleWaveColor, headerCorner: c.site.headerCorner,
    accentColor: c.site.accentColor,
  };
  const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
  // 어느 카테고리에도 속하지 않은 글(예전에 지운 카테고리)
  const known = new Set(c.site.categories.map((x) => x.key));
  const orphan = Object.entries(counts).filter(([k]) => !known.has(k)).reduce((a, [, n]) => a + n, 0);

  const rows = s.categories.map((x) => `
      <li class="cat-row" data-key="${h(x.key)}" data-count="${counts[x.key] || 0}">
        <span class="cat-move">
          <button type="button" class="icon-btn sm" data-act="up" aria-label="위로">▲</button>
          <button type="button" class="icon-btn sm" data-act="down" aria-label="아래로">▼</button>
        </span>
        <input type="text" class="cat-name" value="${h(x.name)}" maxlength="30" required aria-label="카테고리 이름">
        <span class="cat-opts">
          <label class="check"><input type="checkbox" class="cat-game" ${x.game ? 'checked' : ''}> 게임 정보</label>
          <label class="check"><input type="checkbox" class="cat-novel" ${x.novel ? 'checked' : ''}> 소설 연재</label>
        </span>
        <span class="cat-count">${counts[x.key] ? `글 ${counts[x.key]}개` : '글 없음'}</span>
        <button type="button" class="btn sm danger" data-act="del">삭제</button>
      </li>`).join('');

  const tab = SETTINGS_TABS.some(([k]) => k === s.tab) ? s.tab : SETTINGS_TABS[0][0];
  const tabBtn = ([k, label]) => `<button type="button" role="tab" id="tab-${k}" aria-controls="panel-${k}" data-tab="${k}"
        aria-selected="${k === tab}" ${k === tab ? '' : 'tabindex="-1"'}>${label}</button>`;
  const body = `<div class="form-page settings-page" data-settings-tabs data-tab="${tab}">
  <h1>설정</h1>
  ${saved ? '<p class="notice">저장했습니다.</p>' : ''}
  ${errors.map((e) => `<p class="error">${h(e)}</p>`).join('')}
  <form id="settings-form" method="post" action="/settings" class="stack" autocomplete="off">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <input type="hidden" name="categories_json" id="categories-json">
    <input type="hidden" name="tab" value="${tab}" data-tab-input>

    <div class="set-site">
      <label>사이트 제목
        <input type="text" name="site_title" value="${h(s.title)}" maxlength="60" required>
      </label>
      <label>사이트 설명 <small>검색 결과·링크 미리보기에 쓰입니다</small>
        <input type="text" name="site_desc" value="${h(s.desc)}" maxlength="160">
      </label>
    </div>

    <nav class="set-tabs" role="tablist" aria-label="설정 메뉴" hidden>
      ${SETTINGS_TABS.map(tabBtn).join('')}
    </nav>

    <div class="tab-panel" id="panel-design" role="tabpanel" aria-labelledby="tab-design" data-panel="design">
    <!-- 소분류 탭 (자바스크립트가 꺼져 있으면 탭 없이 전부 차례로 보임) -->
    ${subTabs(DESIGN_SUBS, '디자인 설정 메뉴')}
    <div class="sub-panel" id="subpanel-sitename" role="tabpanel" aria-labelledby="sub-sitename" data-subpanel="sitename">
    <section class="set-group" id="site-name">
      <h2 class="nojs-only">사이트 이름</h2>
      <p class="hint">화면 맨 위 헤더에 나오는 사이트 이름의 모양입니다. 이름 자체는 맨 위 <b>사이트 제목</b>에서 바꿉니다.</p>
      <label>사이트 이름 정렬 <small>헤더 안에 나오는 사이트 이름의 가로 위치</small>
        <select name="title_align">
          ${opt('left', s.titleAlign, '왼쪽')}${opt('center', s.titleAlign, '가운데')}${opt('right', s.titleAlign, '오른쪽')}
        </select>
      </label>
      <label>사이트 이름 글꼴
        <select name="title_font" data-tf-select data-hand="${HAND_FONTS.join(' ')}">
          ${TITLE_FONTS.map(([k, label]) => opt(k, s.titleFont, label)).join('')}
        </select>
      </label>
      <label class="check"><input type="checkbox" name="title_bold" value="1" data-tb-check ${s.titleBold ? 'checked' : ''}> 굵게</label>
      <div class="tw-row">
        <label class="check"><input type="checkbox" name="title_wave" value="1" data-tw-check ${s.titleWave ? 'checked' : ''}> 물결 밑줄</label>
        <select name="title_wave_color" data-twc-select aria-label="물결 밑줄 색">
          ${opt('accent', s.titleWaveColor, '포인트 색상')}${opt('text', s.titleWaveColor, '사이트 이름 색상')}
        </select>
      </div>
      <p class="tf-sample${titleFontClass(s.titleFont, s.titleBold, s.titleWave, s.titleWaveColor)}" data-tf-sample aria-label="사이트 이름 미리보기"><em data-tf-text>${h(s.title)}</em></p>
      <p class="hint">나눔손글씨는 굵은 글꼴이 따로 없어, 굵게를 켜면 브라우저가 획을 두껍게 그려서 표현합니다.<br>
        바꾼 뒤 아래 <b>저장</b>을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-corner" role="tabpanel" aria-labelledby="sub-corner" data-subpanel="corner">
    <section class="set-group" id="corner">
      <h2 class="nojs-only">모서리 장식</h2>
      <p class="hint">화면 왼쪽 위 구석에 붙는 접힌 종이 모양 장식입니다. 라이트 모드와 다크 모드에서 각각 어울리는 그림이 나옵니다.</p>
      <label class="check"><input type="checkbox" name="header_corner" value="1" ${s.headerCorner ? 'checked' : ''}> 왼쪽 위 모서리 장식 표시</label>
      <div class="corner-preview" aria-label="모서리 장식 미리보기">
        <span class="corner-box"><img src="/assets/header/transparent.png?v=${ASSET_VER}" alt="" width="100" height="100"><small>라이트 모드</small></span>
        <span class="corner-box dark"><img src="/assets/header/dark.png?v=${ASSET_VER}" alt="" width="100" height="100"><small>다크 모드</small></span>
      </div>
      <p class="hint">바꾼 뒤 아래 <b>저장</b>을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-favicon" role="tabpanel" aria-labelledby="sub-favicon" data-subpanel="favicon">
    <section class="set-group" id="favicon">
      <h2 class="nojs-only">파비콘</h2>
      <p class="hint">브라우저 탭·즐겨찾기·휴대폰 홈 화면에 나오는 작은 사이트 아이콘입니다. 정사각형 그림이 가장 잘 어울리고,
        아니면 가운데를 정사각형으로 잘라 씁니다. 올릴 때 192×192 PNG로 바꾸며 투명 배경은 그대로 남습니다.</p>
      <input type="hidden" name="favicon" value="${h(s.favicon || '')}">
      <div class="fav-preview" data-fav-preview>
        <span class="fav-tab"><img src="${h(s.favicon)}" alt="" width="16" height="16" data-fav-img ${s.favicon ? '' : 'hidden'}><span>${h(c.site.title)}</span></span>
        <img class="fav-big" src="${h(s.favicon)}" alt="파비콘 미리보기" width="64" height="64" data-fav-img ${s.favicon ? '' : 'hidden'}>
        <span class="hint" data-fav-default ${s.favicon ? 'hidden' : ''}>아직 파비콘이 없습니다. 올리기 전에는 탭에 아이콘이 나오지 않습니다.</span>
      </div>
      <div class="cmt-row">
        <label class="btn sm">${s.favicon ? '다른 그림으로 바꾸기' : '그림 고르기'}<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" data-fav-file hidden></label>
        <button type="button" class="btn sm danger" data-fav-clear ${s.favicon ? '' : 'hidden'}>파비콘 지우기</button>
        <span class="hint" data-fav-status></span>
      </div>
      <p class="hint">바꾼 뒤에도 브라우저가 예전 아이콘을 한동안 기억할 수 있습니다. 바로 안 바뀌면 새로고침하거나 탭을 새로 여세요.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-accent" role="tabpanel" aria-labelledby="sub-accent" data-subpanel="accent">
    <section class="set-group" id="accent-color">
      <h2 class="nojs-only">포인트 색상</h2>
      <p class="hint">프로필 버튼, 지금 보고 있는 카테고리, 글 수, 댓글 수, 링크 등 사이트 곳곳의 강조 색입니다. 사이트 이름의 물결 밑줄도 기본은 이 색입니다. 다크 모드에서는 같은 색을 조금 밝게 씁니다.</p>
      ${colorField('accent_color', s.accentColor || DEFAULT_ACCENT, DEFAULT_ACCENT)}
    </section>
    </div>
    </div>

    <div class="tab-panel" id="panel-profile" role="tabpanel" aria-labelledby="tab-profile" data-panel="profile">
    <section class="set-group">
      <h2 class="nojs-only">프로필 페이지</h2>
      <label class="check"><input type="checkbox" name="profile_enabled" value="1" ${s.profileEnabled ? 'checked' : ''}> 카테고리 위에 프로필 메뉴 표시</label>
      <label>메뉴 이름
        <input type="text" name="profile_label" value="${h(s.profileLabel)}" maxlength="20" placeholder="프로필">
      </label>
      <p class="hint">프로필 페이지의 모든 항목이 비어 있으면 방문자에게는 프로필 메뉴 버튼이 보이지 않습니다. 관리자에게는 항시 보입니다.</p>
      <p><a class="btn sm" href="/about/edit">프로필 페이지 편집</a></p>
    </section>
    </div>

    <div class="tab-panel" id="panel-category" role="tabpanel" aria-labelledby="tab-category" data-panel="category">
    <section class="set-group">
      <h2 class="nojs-only">카테고리</h2>
      <label>전체 글 메뉴 이름
        <input type="text" name="all_label" value="${h(s.allLabel)}" maxlength="20" placeholder="전체">
      </label>
      <ul class="cat-list" id="cat-list">${rows}
      </ul>
      <button type="button" class="btn" id="cat-add">+ 카테고리 추가</button>
      <p class="hint"><b>게임 정보</b>에 체크한 카테고리는 글쓰기에서 게임명·플랫폼·플레이 시간·평점 입력란이 나옵니다.<br>
        <b>소설 연재</b>에 체크한 카테고리는 작품 목록 → 목차 → 회차 읽기 화면으로 바뀌고, 글쓰기에서 작품명·화수를 입력합니다.</p>
      <label id="move-wrap">글이 있는 카테고리를 삭제하면, 그 글을 옮길 카테고리
        <select name="move_to" id="move-to"></select>
      </label>
      ${orphan ? `<p class="hint orphan-note">어느 카테고리에도 속하지 않은 글이 ${orphan}개 있습니다. 저장하면 위에서 고른 카테고리로 옮겨집니다.</p>` : ''}
    </section>
    </div>

    <div class="actions" data-save-actions>
      <a class="btn" href="/">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </form>

  <div class="tab-panel" id="panel-manage" role="tabpanel" aria-labelledby="tab-manage" data-panel="manage">
  ${subTabs(MANAGE_SUBS, '관리 설정 메뉴', ['loggedout', 'pwchanged', 'pwerr'].some((k) => c.url.searchParams.has(k)) ? 'security' : '')}
  <div class="sub-panel" id="subpanel-images" role="tabpanel" aria-labelledby="sub-images" data-subpanel="images">
  <section class="set-group" id="images">
    <h2 class="nojs-only">사진 정리</h2>
    <p class="hint">글을 지우거나 본문에서 뺀 사진도 저장소(R2)에는 남아 있습니다. 어느 글·프로필 페이지에서도 쓰지 않는 사진을 찾아 지울 수 있습니다.</p>
    <p><a class="btn" href="/settings/images">안 쓰는 사진 찾기</a></p>
  </section>
  </div>

  <div class="sub-panel" id="subpanel-update" role="tabpanel" aria-labelledby="sub-update" data-subpanel="update">
  <section class="set-group" id="update">
    <h2 class="nojs-only">업데이트</h2>
    <p class="hint">지금 버전: <b>${h(VERSION)}</b>. 새 버전이 나왔는지 확인하고, 버튼 하나로 설치할 수 있습니다. 글·사진·설정은 그대로 남습니다.</p>
    <p><a class="btn" href="/settings/update">업데이트 확인</a></p>
  </section>
  </div>

  <div class="sub-panel" id="subpanel-security" role="tabpanel" aria-labelledby="sub-security" data-subpanel="security">
  <section class="set-group" id="security">
    <h2 class="nojs-only">보안</h2>
    ${c.url.searchParams.has('loggedout') ? '<p class="notice">다른 모든 기기에서 로그아웃했습니다. 이 기기는 로그인 상태가 유지됩니다.</p>' : ''}
    <p class="hint">관리자 로그아웃은 여기서 합니다. PC방·다른 사람 기기 등에서 로그인해 두고 잊었을 때도 사용하세요.</p>
    <form method="post" action="/settings/logout-all" class="logout-all">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <a class="btn" href="/logout?t=${h(c.csrf)}">이 브라우저에서만 로그아웃</a>
      <button type="submit" class="btn" name="keep_this" value="1" data-confirm="이 기기를 뺀 다른 모든 기기에서 로그아웃할까요?">다른 모든 기기에서 로그아웃</button>
      <button type="submit" class="btn danger" name="keep_this" value="0" data-confirm="이 기기를 포함해 모든 기기에서 로그아웃할까요?">이 기기 포함 모두 로그아웃</button>
    </form>
    <p class="hint">· 이 브라우저에서만: 지금 보고 있는 이 브라우저만 로그아웃 (다른 기기는 그대로)<br>
      · 다른 모든 기기: 이 기기만 남기고 전부 로그아웃<br>
      · 이 기기 포함 모두: 지금까지 로그인한 모든 기기 로그아웃</p>
  </section>
  <section class="set-group" id="password">
    <h2>비밀번호 변경</h2>
    ${c.url.searchParams.has('pwchanged') ? '<p class="notice">비밀번호를 바꿨습니다. 다른 기기의 로그인은 모두 끊겼고, 이 기기는 로그인 상태가 유지됩니다.</p>' : ''}
    ${pwError(c.url.searchParams.get('pwerr')) ? `<p class="error">${pwError(c.url.searchParams.get('pwerr'))}</p>` : ''}
    <form method="post" action="/settings/password" class="stack pw-form">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <label>현재 비밀번호
        <input type="password" name="current" required autocomplete="current-password">
      </label>
      <label>새 비밀번호 <small>8자 이상</small>
        <input type="password" name="password" required minlength="8" autocomplete="new-password">
      </label>
      <label>새 비밀번호 확인
        <input type="password" name="password2" required minlength="8" autocomplete="new-password">
      </label>
      <div><button type="submit" class="btn">비밀번호 변경</button></div>
    </form>
    <p class="hint">비밀번호를 바꾸면 보안을 위해 다른 모든 기기의 로그인이 끊기고, 지금 이 기기만 로그인 상태가 유지됩니다.
      현재 비밀번호를 틀리면 로그인 화면과 같은 시도 제한(10분 안에 5번)이 적용됩니다.</p>
  </section>
  </div>
  </div>
</div>`;
  return page(c, {
    title: '설정', noIndex: true, mainClass: 'container',
    // 사이트 이름 글꼴 미리보기용: 나눔손글씨 5종 (사이트 이름 글자 조각만 받으므로 가벼움, 관리자 화면에서만)
    extraStyles: HAND_FONTS.map((k) => `<link rel="stylesheet" href="/assets/fonts/nanum/${k}.css?v=${ASSET_VER}">`).join('\n'),
    extraScripts: `<script src="/assets/settings.js?v=${ASSET_VER}"></script>`,
  }, body);
}

async function settingsSave(c) {
  requireAdmin(c);
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  const str = (k, max) => mbSubstr(String(f.get(k) ?? '').trim().replace(/\s+/g, ' '), max);

  const errors = [];
  let input = [];
  try { input = JSON.parse(String(f.get('categories_json') || '[]')); } catch { input = null; }
  if (!Array.isArray(input)) { errors.push('카테고리 정보를 읽지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.'); input = []; }

  // 카테고리 정리: 주소(?cat=)는 모두 코드형(c + 16진수 8자리)으로 통일.
  // 새 카테고리는 새 코드를 만들고, diary·game 같은 예전 글자형 주소는 새 코드로 바꿈(글도 함께 옮김)
  const CODE_KEY = /^c[0-9a-f]{8}$/;
  const used = new Set();
  const renames = {}; // 예전 주소 → 새 코드 (글을 옮기는 데만 사용)
  const cats = [];
  for (const x of input.slice(0, MAX_CATEGORIES)) {
    const name = mbSubstr(String(x && x.name || '').trim().replace(/\s+/g, ' '), 30);
    if (!name) continue;
    const oldKey = String(x.key || '');
    let key = oldKey;
    if (!CODE_KEY.test(key) || used.has(key)) {
      do { key = 'c' + randomHex(4); } while (used.has(key));
      if (/^[a-z0-9_-]{1,40}$/i.test(oldKey) && findCat(c.site, oldKey)) renames[oldKey] = key;
    }
    used.add(key);
    // 소설 연재와 게임 정보는 함께 쓰지 않음 (소설 연재가 우선)
    cats.push({ key, name, game: !!x.game && !x.novel, novel: !!x.novel });
  }
  if (!cats.length) errors.push('카테고리는 하나 이상 있어야 합니다.');

  const form = {
    title: str('site_title', 60), desc: str('site_desc', 160),
    allLabel: str('all_label', 20) || '전체', profileLabel: str('profile_label', 20) || '프로필',
    profileEnabled: !!f.get('profile_enabled'),
    categories: cats.length ? cats : c.site.categories,
    favicon: /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.png$/.test(String(f.get('favicon') || '')) ? String(f.get('favicon')) : '',
    titleAlign: ['center', 'right'].includes(String(f.get('title_align'))) ? String(f.get('title_align')) : 'left',
    titleFont: titleFontOf(String(f.get('title_font'))),
    titleBold: !!f.get('title_bold'),
    titleWave: !!f.get('title_wave'),
    titleWaveColor: f.get('title_wave_color') === 'text' ? 'text' : 'accent',
    headerCorner: !!f.get('header_corner'),
    accentColor: normColor(f.get('accent_color')),
    tab: SETTINGS_TABS.some(([k]) => k === f.get('tab')) ? String(f.get('tab')) : 'design',
  };
  if (String(f.get('accent_color') || '').trim() && !form.accentColor) errors.push('포인트 색상 코드는 #7044C4 처럼 # 뒤에 6자리(0~9, A~F)로 입력하세요.');
  if (!form.title) errors.push('사이트 제목을 입력하세요.');
  if (errors.length) return settingsForm(c, form, errors);

  // 삭제된(또는 원래 어디에도 속하지 않은) 카테고리의 글 → 선택한 카테고리로 이동
  const counts = await postCounts(c.env);
  const keep = new Set(cats.map((x) => x.key));
  // 주소만 바뀐 카테고리의 글은 "삭제된 카테고리"로 보지 않음 (아래에서 새 코드로 옮김)
  const orphanKeys = Object.keys(counts).filter((k) => !keep.has(k) && !renames[k]);
  const moveIdx = parseInt(f.get('move_to'), 10);
  const target = (cats[moveIdx] || cats[0]).key;

  const stmts = [
    upsertStmt(c.env, 'site_title', form.title),
    upsertStmt(c.env, 'site_desc', form.desc),
    upsertStmt(c.env, 'all_label', form.allLabel),
    upsertStmt(c.env, 'profile_label', form.profileLabel),
    upsertStmt(c.env, 'profile_enabled', form.profileEnabled ? '1' : '0'),
    upsertStmt(c.env, 'categories', JSON.stringify(cats)),
    upsertStmt(c.env, 'favicon', form.favicon),
    upsertStmt(c.env, 'title_align', form.titleAlign),
    upsertStmt(c.env, 'title_font', form.titleFont),
    upsertStmt(c.env, 'title_bold', form.titleBold ? '1' : '0'),
    upsertStmt(c.env, 'title_wave', form.titleWave ? '1' : '0'),
    upsertStmt(c.env, 'title_wave_color', form.titleWaveColor),
    upsertStmt(c.env, 'header_corner', form.headerCorner ? '1' : '0'),
    // 기본 포인트 색과 같으면 비워 둠 (나중에 기본값이 바뀌어도 따라가도록)
    upsertStmt(c.env, 'accent_color', form.accentColor && form.accentColor !== DEFAULT_ACCENT ? form.accentColor : ''),
  ];
  // 주소가 바뀐 카테고리: 글·작품 정보를 새 코드로 옮김
  for (const [oldKey, newKey] of Object.entries(renames)) {
    stmts.push(c.env.DB.prepare('UPDATE posts SET category = ? WHERE category = ?').bind(newKey, oldKey));
    stmts.push(c.env.DB.prepare('UPDATE series_info SET category = ? WHERE category = ?').bind(newKey, oldKey));
  }
  if (orphanKeys.length) {
    const inList = orphanKeys.map(() => '?').join(', ');
    stmts.push(c.env.DB.prepare(`UPDATE posts SET category = ? WHERE category IN (${inList})`).bind(target, ...orphanKeys));
    // 작품 정보(줄거리·표지)도 글과 함께 옮김. 옮길 카테고리에 같은 이름의 작품이 이미 있으면 그쪽 정보를 남김
    stmts.push(c.env.DB.prepare(`UPDATE OR IGNORE series_info SET category = ? WHERE category IN (${inList})`).bind(target, ...orphanKeys));
  }
  // 어느 카테고리에도 속하지 않는 작품 정보 정리 (남아 있으면 표지 사진이 '사용 중'으로 잡혀 사진 정리에서 지워지지 않음)
  const keepKeys = cats.map((x) => x.key);
  stmts.push(c.env.DB.prepare(`DELETE FROM series_info WHERE category NOT IN (${keepKeys.map(() => '?').join(', ')})`).bind(...keepKeys));
  await c.env.DB.batch(stmts);
  return redirect(`/settings?saved=1#${form.tab}`);
}

// ---------- 이미지 업로드 (1회 요청 = 1장 + 썸네일) ----------
function sniffImage(b) {
  const a = (s, e) => String.fromCharCode(...b.subarray(s, e));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (b[0] === 0x89 && a(1, 4) === 'PNG') return ['png', 'image/png'];
  if (a(0, 4) === 'GIF8') return ['gif', 'image/gif'];
  if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return ['webp', 'image/webp'];
  if (a(4, 8) === 'ftyp' && /^avi[fs]$/.test(a(8, 12))) return ['avif', 'image/avif'];
  return null;
}

async function uploadImage(c) {
  const fail = (msg, status = 400) => json({ error: msg }, status);
  if (!c.session.admin) return fail('로그인이 필요합니다.', 403);
  if (c.request.method !== 'POST') return fail('잘못된 요청', 405);
  if (!(await csrfOk(c.session, c.request.headers.get('X-CSRF-Token')))) return fail('보안 토큰이 만료되었습니다. 페이지를 새로고침하세요.');
  if (!c.env.BUCKET) return fail('R2 저장소가 연결되지 않았습니다. BUCKET 바인딩을 확인하세요.', 500);

  let form;
  try { form = await c.request.formData(); } catch { return fail('파일이 서버에 도착하지 않았습니다.'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail('파일이 없습니다.');
  const maxMb = c.cfg.maxUploadMb;
  if (file.size > maxMb * 1024 * 1024) return fail(`이미지 1장은 최대 ${maxMb}MB까지 올릴 수 있습니다.`);

  const raw = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(raw);
  if (!type) return fail('지원하지 않는 형식입니다. (jpg, png, gif, webp, avif)');
  // 사진 속 위치(GPS) 등 개인정보 메타데이터 제거 ("원본 그대로"로 올려도 적용)
  const buf = stripMetadata(raw, type[0]);

  const now = nowKst(); // 'YYYY-MM-DD HH:MM:SS'
  const sub = now.slice(0, 4) + '/' + now.slice(5, 7);
  const name = now.slice(8, 10) + now.slice(11, 19).replace(/:/g, '') + '_' + randomHex(5);
  const key = `${sub}/${name}.${type[0]}`;
  const cache = { contentType: type[1], cacheControl: 'public, max-age=31536000, immutable' };
  await c.env.BUCKET.put(key, buf, { httpMetadata: cache });

  // 브라우저가 만든 목록용 썸네일 (WebP/JPEG만 허용)
  let thumb = null;
  const t = form.get('thumb');
  if (t && typeof t !== 'string' && t.size > 0 && t.size < 2 * 1024 * 1024) {
    const tb = new Uint8Array(await t.arrayBuffer());
    const tt = sniffImage(tb);
    if (tt && (tt[0] === 'webp' || tt[0] === 'jpg')) {
      const tkey = `${sub}/${name}_t.${tt[0]}`;
      await c.env.BUCKET.put(tkey, tb, { httpMetadata: { ...cache, contentType: tt[1] } });
      thumb = '/uploads/' + tkey;
    }
  }

  // 휴대폰용 중간 크기 (WebP/JPEG만, 본문 srcset 용). 원본과 같은 이름 + _m
  let mid = null;
  const midWidth = parseInt(form.get('mid_width'), 10) || 0;
  const mf = form.get('mid');
  if (mf && typeof mf !== 'string' && mf.size > 0 && mf.size < 4 * 1024 * 1024 && midWidth > 0 && midWidth <= 4000) {
    const mb = new Uint8Array(await mf.arrayBuffer());
    const mt = sniffImage(mb);
    if (mt && (mt[0] === 'webp' || mt[0] === 'jpg')) {
      const mkey = `${sub}/${name}_m.${mt[0]}`;
      await c.env.BUCKET.put(mkey, mb, { httpMetadata: { ...cache, contentType: mt[1] } });
      mid = '/uploads/' + mkey;
    }
  }

  const width = parseInt(form.get('width'), 10) || null;
  const height = parseInt(form.get('height'), 10) || null;
  return json({ location: '/uploads/' + key, width, height, thumb, mid, midWidth: mid ? midWidth : null });
}

// ---------- 이미지 제공 (R2 → 브라우저) ----------
async function serveUpload(c, path) {
  let key = '';
  try { key = decodeURIComponent(path.slice('/uploads/'.length)); } catch { /* 깨진 주소 → 아래에서 404 */ }
  if (!/^\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/.test(key) || !c.env.BUCKET) {
    return new Response('Not found', { status: 404, headers: baseHeaders() });
  }
  if (c.request.method !== 'GET' && c.request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: baseHeaders({ Allow: 'GET, HEAD' }) });
  }
  // 비공개 글에만 쓰인 사진은 관리자에게만 보여줌 (방문자가 주소를 알아도 열리지 않음)
  // vis: 'private'(비공개 글에만 쓰임) / 'public'(누구나 보는 사진) / 'unused'(아직 어디에도 안 쓰임 — 글쓰기 중 등)
  const vis = await imageVisibility(c.env, key);
  if (vis === 'private') {
    const site = await loadSite(c.env);
    const session = await readSession(c.request, site.secret);
    if (!session.admin) return new Response('Not found', { status: 404, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
  }
  const obj = await c.env.BUCKET.get(key, { onlyIf: c.request.headers });
  if (obj === null) return new Response('Not found', { status: 404, headers: baseHeaders() });

  const headers = new Headers(baseHeaders());
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // 공개 사진: 방문자 브라우저에는 1년 보관, Cloudflare 서버(공유 캐시)에는 1시간만
  //   → Cloudflare 는 /uploads 응답을 실제로 저장해 두고 내주기 때문에, 1년으로 두면 글을 비공개로 바꿔도
  //     저장본이 우리 검사를 거치지 않고 계속 나감. 1시간으로 줄여 늦어도 1시간 뒤부터는 다시 검사를 거치게 함
  // 비공개 글 사진·아직 안 쓰인 사진(비공개 글을 쓰는 중일 수 있음): 보는 사람 브라우저에만 잠깐, 공유 캐시 금지
  if (vis === 'public') {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('Cloudflare-CDN-Cache-Control', 'public, max-age=3600');
  } else {
    headers.set('Cache-Control', 'private, max-age=600');
  }
  headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
  return new Response(c.request.method === 'HEAD' ? null : obj.body, { headers });
}

// ---------- 로그인 / 로그아웃 ----------
async function login(c) {
  const hash = c.site.adminHash;
  if (hash === null) return redirect('/install');

  const getNext = c.url.searchParams.get('next');
  if (c.session.admin) return redirect(safeNext(getNext));

  let err = '';
  let next = safeNext(getNext);
  if (c.request.method === 'POST') {
    const f = await c.request.formData();
    next = safeNext(f.get('next'));
    if (!sameOrigin(c.request)) throw new HttpError(400, '잘못된 요청입니다.');
    // 로그인 시도 제한: 같은 사람(IP)이 10분 안에 5번 틀리면 그 사람만 10분 잠금
    // (다른 사람이 틀려도 관리자 본인은 잠기지 않음)
    const r = await checkAdminPassword(c, f.get('password'), await ipHash(c.request, c.site.secret, 'login'));
    if (r.ok) return redirect(next, { 'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)) });
    err = r.wasLocked ? '로그인 시도가 너무 많습니다. 10분 후 다시 시도하세요.'
      : r.left <= 0 ? '비밀번호를 5번 틀렸습니다. 10분 후 다시 시도하세요.'
      : `비밀번호가 올바르지 않습니다. (${r.left}번 더 틀리면 10분간 잠깁니다)`;
  }

  return page(c, { title: '로그인', noIndex: true, mainClass: 'container' }, `<div class="form-page auth-page">
  <h1>관리자 로그인</h1>
  ${err ? `<p class="error">${h(err)}</p>` : ''}
  <form method="post" action="/login" class="stack">
    <input type="hidden" name="next" value="${h(next)}">
    <label>비밀번호
      <input type="password" name="password" required autofocus autocomplete="current-password">
    </label>
    <button class="btn primary" type="submit">로그인</button>
  </form>
</div>`);
}

const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_SEC = 600;
// 비밀번호 변경의 시도 횟수를 세는 칸 이름. IP 해시는 secret 이 섞여 있어, 같은 화면의 "다른 모든 기기에서 로그아웃"
// (secret 을 새로 바꿈)을 누를 때마다 횟수가 0으로 돌아감 → 로그인된 기기를 손에 넣은 사람이 무한히 맞혀 볼 수 있으므로
// 비밀번호 변경은 IP 와 상관없이 이 이름 하나로 셈
const PW_CHANGE_BUCKET = 'pwchange';

/**
 * 관리자 비밀번호 확인 + 시도 제한 (로그인·비밀번호 변경 공통).
 * bucket(틀린 횟수를 세는 칸)에서 10분 안에 5번 틀리면 10분 동안 맞혀 보지 못함. 틀리면 1초 쉼(무작위 대입을 느리게)
 * → { ok } / { ok: false, wasLocked(이미 잠겨 있었음), left(남은 기회) }
 */
async function checkAdminPassword(c, password, bucket) {
  const db = c.env.DB;
  const since = Math.floor(Date.now() / 1000) - LOGIN_LOCK_SEC;
  const fails = await db.prepare('SELECT COUNT(*) AS n FROM login_fails WHERE ip_hash = ? AND t >= ?').bind(bucket, since).first();
  if (fails.n >= LOGIN_MAX_FAILS) return { ok: false, wasLocked: true, left: 0 };
  if (await verifyPassword(String(password ?? ''), c.site.adminHash)) {
    await db.prepare('DELETE FROM login_fails WHERE ip_hash = ?').bind(bucket).run();
    return { ok: true };
  }
  await db.batch([
    db.prepare('INSERT INTO login_fails (ip_hash, t) VALUES (?, ?)').bind(bucket, Math.floor(Date.now() / 1000)),
    db.prepare('DELETE FROM login_fails WHERE t < ?').bind(since - 3600), // 오래된 기록 정리
  ]);
  await new Promise((r) => setTimeout(r, 1000));
  return { ok: false, wasLocked: false, left: LOGIN_MAX_FAILS - fails.n - 1 };
}

const LOGIN_FAILS_SQL = [
  'CREATE TABLE IF NOT EXISTS login_fails (ip_hash TEXT NOT NULL, t INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS idx_login_fails ON login_fails (ip_hash, t)',
];

/** 안 쓰는 사진 정리: GET = 찾아서 보여주기, POST = 삭제 */
async function cleanImages(c) {
  requireAdmin(c);
  const fmtSize = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
  let done = '';
  if (c.request.method === 'POST') {
    const f = await c.request.formData();
    await requireCsrf(c, f.get('csrf'));
    // 지우기 직전에 다시 계산 (그 사이 새 글에 쓰인 사진은 지우지 않도록)
    const unusedNow = await findUnusedImages(c.env);
    await deleteImages(c.env, unusedNow.map((x) => x.key));
    done = `사진 ${unusedNow.length}개(${fmtSize(unusedNow.reduce((a, x) => a + x.size, 0))})를 지웠습니다.`;
  }
  const unused = await findUnusedImages(c.env);
  const total = unused.reduce((a, x) => a + x.size, 0);
  const photos = unused.filter((x) => !/_t\.\w+$/.test(x.key)); // 미리보기는 썸네일 빼고 원본 사진만
  const preview = photos.slice(0, 24);

  const body = `<div class="form-page settings-page">
  <h1>사진 정리</h1>
  ${done ? `<p class="notice">${h(done)}</p>` : ''}
  <p class="hint">어느 글·프로필 페이지에서도 쓰지 않는 사진입니다. 글을 쓰는 중에 올려 두고 아직 저장하지 않은 사진이 지워지지 않도록, 올린 지 ${CLEAN_MIN_AGE_DAYS}일이 안 된 사진은 빼고 찾습니다.</p>
  ${unused.length ? `
  <p><b>${unused.length}개</b> · ${fmtSize(total)} <span class="hint">(목록 썸네일 포함)</span></p>
  <ul class="img-grid">${preview.map((x) => `<li><img src="/uploads/${h(x.key)}" alt="" loading="lazy"></li>`).join('')}</ul>
  ${photos.length > preview.length ? `<p class="hint">사진 ${photos.length}장 중 ${preview.length}장만 미리 보여줍니다.</p>` : ''}
  <form method="post" action="/settings/images" data-confirm="안 쓰는 사진 ${unused.length}개를 지울까요? 되돌릴 수 없습니다.">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <div class="actions"><a class="btn" href="/settings#manage">돌아가기</a><button type="submit" class="btn danger">모두 지우기</button></div>
  </form>` : `<p class="notice">정리할 사진이 없습니다.</p><p><a class="btn" href="/settings#manage">돌아가기</a></p>`}
</div>`;
  return page(c, { title: '사진 정리', noIndex: true, mainClass: 'container' }, body);
}

// 비밀번호 변경 실패 안내 (주소의 ?pwerr= 값 → 문구. 목록에 없는 값은 무시)
const PW_ERRORS = {
  wrong: '현재 비밀번호가 올바르지 않습니다.',
  locked: '비밀번호를 여러 번 틀렸습니다. 10분 후 다시 시도하세요.',
  short: '새 비밀번호는 8자 이상이어야 합니다.',
  mismatch: '새 비밀번호 확인이 일치하지 않습니다.',
};
// 객체에 원래 있는 이름(constructor·toString 등)이 ?pwerr= 로 들어와도 엉뚱한 글이 나오지 않게, 목록에 직접 적은 것만 씀
const pwError = (k) => (k && Object.hasOwn(PW_ERRORS, k) ? PW_ERRORS[k] : '');

/**
 * 비밀번호 변경: 현재 비밀번호를 확인한 뒤 새 비밀번호로 바꿈.
 * 현재 비밀번호 확인은 로그인과 같은 시도 제한(checkAdminPassword)을 쓰되 IP 가 아닌 하나의 이름(PW_CHANGE_BUCKET)으로 셈
 * — 로그인된 기기를 잠깐 빌린 사람이 비밀번호를 맞혀 보지 못하게.
 * 바꾼 뒤에는 로그인 서명 비밀값(secret)도 새로 바꿔 다른 기기의 로그인을 모두 끊고, 이 기기만 새 쿠키로 유지.
 */
async function changePassword(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings#manage');
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  const back = (err) => redirect(`/settings?pwerr=${err}#manage`);
  const pw = String(f.get('password') ?? '');
  if (Array.from(pw).length < 8) return back('short');
  if (pw !== String(f.get('password2') ?? '')) return back('mismatch');

  const r = await checkAdminPassword(c, f.get('current'), PW_CHANGE_BUCKET);
  if (!r.ok) return back(r.left <= 0 ? 'locked' : 'wrong');
  await setSetting(c.env, 'admin_hash', await hashPassword(pw));
  await setSetting(c.env, 'secret', randomHex(32));
  return redirect('/settings?pwchanged=1#manage', { 'Set-Cookie': await makeSessionCookie(c.env, isSecure(c.request)) });
}

/**
 * 모든 기기에서 로그아웃: 로그인 쿠키 서명에 쓰는 비밀값(secret)을 새로 바꿔
 * 지금까지 발급된 로그인을 전부 무효로 만듦. 버튼을 누른 이 기기만 새 쿠키로 계속 로그인 유지.
 */
async function logoutAllDevices(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings');
  const f = await c.request.formData();
  await requireCsrf(c, f.get('csrf'));
  await setSetting(c.env, 'secret', randomHex(32));
  const keepThis = f.get('keep_this') === '1';
  return redirect(keepThis ? '/settings?loggedout=1#manage' : '/',
    { 'Set-Cookie': keepThis ? await makeSessionCookie(c.env, isSecure(c.request)) : clearSessionCookie(isSecure(c.request)) });
}

/** 이 브라우저에서만 로그아웃 (설정 → 관리 → 보안의 버튼). 보안 토큰이 맞을 때만, 끝나면 첫 페이지로 */
async function logout(c) {
  const t = c.url.searchParams.get('t');
  if (c.session.admin && !(await csrfOk(c.session, t))) return redirect('/');
  return redirect('/', { 'Set-Cookie': clearSessionCookie(isSecure(c.request)) });
}

// ---------- 설치 (최초 1회: 테이블 생성 + 관리자 비밀번호) ----------
async function install(c) {
  // 설치가 끝난 사이트에서는 설치 화면을 보여주지 않음 (내부 연결 상태가 드러나지 않게)
  if (c.site.adminHash !== null) return redirect('/');
  await c.env.DB.batch(SCHEMA.map((sql) => c.env.DB.prepare(sql)));
  await ensureCommentsTable(c.env);
  await c.env.DB.batch(LOGIN_FAILS_SQL.map((s) => c.env.DB.prepare(s)));
  await ensurePostImages(c.env);
  await migrate(c.env, c.site.schemaVersion); // DB 구조 변경 번호 맞추기 (비밀번호를 잊어 다시 설치하는 예전 DB 도 빠진 칸을 채움)

  let installed = (await getSetting(c.env, 'admin_hash')) !== null;
  let justDone = false;
  let err = '';

  if (!installed && c.request.method === 'POST') {
    if (!sameOrigin(c.request)) throw new HttpError(400, '잘못된 요청입니다.');
    const f = await c.request.formData();
    const pw = String(f.get('password') ?? '');
    const pw2 = String(f.get('password2') ?? '');
    if (Array.from(pw).length < 8) err = '비밀번호는 8자 이상이어야 합니다.';
    else if (pw !== pw2) err = '비밀번호 확인이 일치하지 않습니다.';
    else {
      if (!(await getSetting(c.env, 'secret'))) await setSetting(c.env, 'secret', randomHex(32));
      // 동시에 두 번 설치되지 않도록 비어 있을 때만 저장
      const r = await c.env.DB.prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO NOTHING')
        .bind('admin_hash', await hashPassword(pw)).run();
      installed = true;
      justDone = r.meta.changes > 0;
    }
  }

  let r2ok = false;
  try { if (c.env.BUCKET) { await c.env.BUCKET.head('__check__'); r2ok = true; } } catch { r2ok = false; }

  const body = `<div class="form-page auth-page">
  <h1>설치</h1>
  <ul class="checklist">
    <li class="ok">D1 데이터베이스 연결 및 테이블 생성 완료</li>
    <li class="${r2ok ? 'ok' : 'ng'}">R2 이미지 저장소 ${r2ok ? '연결 확인' : '연결 안 됨 — BUCKET 바인딩을 확인하세요'}</li>
    <li class="ok">이미지 1장 최대 ${c.cfg.maxUploadMb}MB · 썸네일 ${THUMB_WIDTH}px (브라우저에서 생성)</li>
  </ul>
  ${installed
    ? `<p class="notice">${justDone ? '관리자 비밀번호가 설정되었습니다.' : '이미 설치되어 있습니다. (비밀번호를 바꾸려면 README의 “비밀번호를 잊었어요”를 보세요)'}</p>
    <p><a class="btn primary" href="/login">로그인하러 가기</a></p>`
    : `${err ? `<p class="error">${h(err)}</p>` : ''}
    <form method="post" action="/install" class="stack">
      <label>관리자 비밀번호 (8자 이상)
        <input type="password" name="password" required minlength="8" autocomplete="new-password">
      </label>
      <label>비밀번호 확인
        <input type="password" name="password2" required minlength="8" autocomplete="new-password">
      </label>
      <button class="btn primary" type="submit">설치 완료</button>
    </form>`}
</div>`;
  return page(c, { title: '설치', noIndex: true, mainClass: 'container' }, body);
}

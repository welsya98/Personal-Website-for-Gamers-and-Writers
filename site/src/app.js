// 글러+겜덕후를 위한 무료 개인 홈페이지 — Cloudflare Workers 버전 (D1 = 글·설정, R2 = 이미지, 진입점은 src/worker.js)
import { THUMB_WIDTH, ASSET_VER, siteConfig } from './config.js';
import { migrate, SCHEMA_VERSION } from './migrate.js';
import { updateApi, updatePage, updateNotice, noteVersionChange } from './updater.js';
import { VERSION } from './version.js';
import { recordError, errorNotice, errorsPage } from './errors.js';
import {
  h, loadSite, findCat, categoryName, stars, mbSubstr, excerpt, plainText, firstImageSrc, renderContent,
  nowKst, fmtDate, isoKst, getSetting, setSetting, randomHex, readSession, sessionSecret, readSessionSecret, csrfToken, getCookie, countsStaleStmt, tooOften, baseHeaders,
} from './lib.js';
import { HttpError, htmlResponse, redirect, isSecure, requireAdmin, requireCsrf, page, notFound, readForm } from './http.js';
import { settingsForm, settingsSave, cleanImages } from './settings.js';
import { uploadImage, serveUpload } from './uploads.js';
import { login, logout, changePassword, logoutAllDevices } from './auth.js';
import { install } from './install.js';
import { countRows } from './counts.js';
import { layout } from './layout.js';
import { profilePage, profileForm, profileSave } from './profile.js';
import {
  isNovelCat, countChars, nextEpisode, novelCategoryPage, seriesPage, episodeParts, seriesEdit, seriesInfoCleanupStmt,
} from './novel.js';
import {
  postImagesStmts, forgetPostImagesStmt,
} from './images.js';
import {
  renderComments, handleComment, deleteCommentsStmt,
  unseenComments, notifyHtml, markCommentsSeen,
} from './comments.js';

// 글쓰기 편집기 TinyMCE 6.8.4 (MIT). 외부 CDN 대신 사이트 안(public/vendor/tinymce)에 둔 사본을 씀
// → CDN 이 해킹돼도 관리자 화면에서 남의 스크립트가 돌지 않음. 필요한 플러그인·스킨만 복사해 둠
// 주소 끝의 ?v= 는 TinyMCE 버전: 사본을 새 버전으로 바꾸면 이 숫자도 바꿔야 브라우저가 예전 파일(30일 보관)을 버리고 새로 받음
const TINYMCE = '/vendor/tinymce/tinymce.min.js?v=6.8.4';
const MAX_CONTENT_BYTES = 1_900_000; // D1 한 칸 최대 2MB

const byteLen = (s) => new TextEncoder().encode(String(s)).length;
/** 글 작성 날짜 칸 값('YYYY-MM-DDTHH:MM')이 실제 있는 날짜·시각인지 (13월·2월 31일 같은 값은 거부 → 지금 시각으로) */
function validLocalDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d, hh, mi] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, hh, mi));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && t.getUTCHours() === hh && t.getUTCMinutes() === mi;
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
      headers: baseHeaders({ Location: `https://${cfg.canonicalHost}${url.pathname}${url.search}`, 'Cache-Control': 'public, max-age=3600' }), // 공통 보안 헤더도 같이
    });
  }

  // nonce: 이 응답에 직접 넣는 스크립트에만 붙이는 일회용 표 (콘텐츠 보안 정책이 이 표가 있는 스크립트만 실행)
  const c = { request, env, ctx, url, cfg, site: null, session: { admin: false }, csrf: '', nonce: randomHex(16) };
  try {
    if (!env.DB) throw new HttpError(500, 'D1 데이터베이스가 연결되지 않았습니다. wrangler.toml 의 DB 바인딩을 확인하세요.');
    if (path.startsWith('/uploads/')) return await serveUpload(c, path);

    // 업데이트 요청(파일 올리기 등)은 CPU 를 아끼려고 사이트 설정 전체를 읽지 않음: 로그인 확인에 필요한 값만
    if (path.startsWith('/settings/update/')) {
      c.session = await readSession(request, await readSessionSecret(env));
      return await updateApi(c, path.slice('/settings/update/'.length));
    }
    c.site = await loadSite(env);
    // 새 버전에서 DB 구조가 바뀌었으면 이미 설치한 DB 에도 적용 (설치 전이면 /install 에서 함).
    // 비밀번호를 지워 다시 설치하는 중인 DB(관리자 비밀번호는 없지만 구조 번호는 있음)도 적용 → 그사이 글 화면이 오류 나지 않게
    if ((c.site.adminHash !== null || c.site.schemaVersion > 0) && c.site.schemaVersion < SCHEMA_VERSION) await migrate(env, c.site.schemaVersion);
    // 지금 올라가 있는 코드 버전을 DB 에 적어 둠 → 버튼이 아닌 방법(직접 배포 등)으로 버전이 바뀌면 업데이트 기록에 남기고 되돌리기 기준을 바로잡음
    if (c.site.adminHash !== null && c.site.codeVersion !== VERSION) await noteVersionChange(env, c.site.codeVersion);
    c.session = await readSession(request, sessionSecret(c.site));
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
      case '/settings/update': requireAdmin(c); return await updatePage(c);
      case '/settings/errors': requireAdmin(c); return await errorsPage(c);
      case '/series/edit': return await seriesEdit(c);
      case '/login':      return await login(c);
      case '/logout':     return await logout(c);
      case '/install':    return await install(c);
    }
    return notFound(c);
  } catch (e) {
    if (e instanceof HttpError && e.location) return redirect(e.location);
    const msg = String(e && e.message || e);
    // 표가 없다는 오류: 설치 전이면 설치 안내. 이미 설치한 사이트(비밀번호가 있음)라면 DB 구조 바꾸기가 덜 끝난 것이므로
    // 설치 안내 대신 아래의 일반 오류로 (관리자 오류 기록에도 남음)
    if (/no such table/i.test(msg) && !(c && c.site && c.site.adminHash)) {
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

// ---------- 글 수 ----------
// 카테고리·공개 여부별 글 수는 세어 둔 값을 씀 (counts.js 의 countRows)

/** 목록에 보이는 글 수 (목록 쿼리와 같은 기준). cat: 카테고리 키, 없으면 "전체"(소설 연재 카테고리 제외) */
async function listTotal(c, cat) {
  const novelKeys = c.site.categories.filter((x) => x.novel).map((x) => x.key);
  return (await countRows(c))
    .filter((r) => (c.session.admin || !r.is_private) && (cat ? r.category === cat : !novelKeys.includes(r.category)))
    .reduce((a, r) => a + r.n, 0);
}

// ---------- 왼쪽 메뉴: 카테고리별 글 수 ----------
/**
 * { counts: {[카테고리 키 | '']: 글 수} } — '' = "전체" 수 (목록과 같은 기준: 소설 카테고리 제외).
 * 소설 카테고리는 회차 수. 방문자에게는 비공개 글을 세지 않음 (목록에 보이는 수와 같게). 쿼리 하나로 끝냄
 */
async function sideCounts(c) {
  const results = await countRows(c);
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
  <input type="hidden" id="content-field" value="${h(content)}">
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
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const content = String(f.get('content') ?? '');
  if (byteLen(content) > MAX_CONTENT_BYTES) return homeForm(c, content, [TOO_LONG_MSG]);
  await setSetting(c.env, HOME_KEY, content);
  return redirect('/#saved'); // #saved: 저장이 끝났다는 표시 → 편집기의 임시 저장본을 지움 (site.js)
}

// ---------- 글 목록 ----------
// /list = 전체 글 목록 (+ ?cat= · ?q= · ?game= · ?series= · ?page=)
const LIST_PARAMS = ['cat', 'q', 'game', 'series', 'page'];

// 글 보기·수정에서 읽는 칸 (검색용 본문 body_text 는 커서 빼고 읽음)
const POST_COLS = 'id, category, title, content, excerpt, thumb, game_title, platform, playtime, rating, is_private, no_copy, views, created_at, updated_at, series, episode, char_count';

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
    // (AND body_text IS NULL: 그사이 글을 고쳐 저장했으면 새 본문 기준 값이 이미 들어 있으므로 옛 본문 기준으로 덮어쓰지 않음)
    await env.DB.batch(results.map((r) => env.DB.prepare('UPDATE posts SET body_text = ? WHERE id = ? AND body_text IS NULL').bind(plainText(r.content), r.id)));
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

// 방문자 검색 횟수 제한: 검색과 아주 깊은 쪽은 글을 많이 훑어 D1 읽기 사용량이 많으므로, 같은 곳(IP)에서 1분에 30번까지 (lib.js 의 tooOften)
const SEARCH_LIMIT = 30;
const DEEP_ROWS = 300; // 목록에서 앞의 글을 이만큼 이상 건너뛰는 쪽(깊은 쪽)도 검색처럼 횟수를 셈
const searchTooOften = (request) => tooOften('search', request, SEARCH_LIMIT);

async function listPage(c) {
  const p = c.url.searchParams;
  let cat = p.get('cat') || '';
  if (!findCat(c.site, cat)) cat = '';
  const q = mbSubstr((p.get('q') || '').trim(), 100); // 검색어는 100자까지 (너무 긴 검색어로 쿼리가 무거워지지 않게)
  const game = (p.get('game') || '').trim();
  // 쪽 번호는 1~10만 (엄청 큰 수를 넣으면 DB 가 숫자로 받지 못해 서버 오류가 나고, 깊은 쪽일수록 읽는 양이 많아짐)
  let pageNo = Math.min(100000, Math.max(1, parseInt(p.get('page'), 10) || 1));
  // 검색과 아주 깊은 쪽은 한 번에 글을 많이 훑어 D1 무료 읽기 한도를 씀 → 방문자는 1분에 30번까지 (사람이 읽는 속도로는 걸리지 않음)
  if (!c.session.admin && (q || (pageNo - 1) * c.cfg.postsPerPage >= DEEP_ROWS) && searchTooOften(c.request)) {
    throw new HttpError(429, q ? '검색을 너무 자주 했습니다. 1분쯤 뒤에 다시 시도하세요.' : '목록을 너무 빨리 넘겼습니다. 1분쯤 뒤에 다시 시도하세요.');
  }
  // 소설 연재 카테고리: 작품 목록 / 작품 목차 화면 (검색 중일 때는 일반 목록)
  if (cat && !q && !game && isNovelCat(c.site, cat)) {
    const series = (p.get('series') || '').trim();
    return series ? seriesPage(c, cat, series) : novelCategoryPage(c, cat);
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

  const per = c.cfg.postsPerPage;
  // 글마다 조회수·댓글 수(삭제된 댓글 제외)도 함께.
  // 검색 중이면 본문에서 검색어가 처음 나온 곳부터(앞 15자 포함) 150자(snip)도 함께 → 목록 미리보기에 글 앞부분 대신 보여 줌
  const snipCols = q ? `, CASE WHEN instr(lower(body_text), lower(?)) > 0
         THEN substr(body_text, max(1, instr(lower(body_text), lower(?)) - 15), 150) END AS snip,
       max(1, instr(lower(body_text), lower(?)) - 15) AS snip_from, length(body_text) AS body_len` : '';
  // 검색·게임별: 맞는 글 수(total_n)를 같은 쿼리에서 함께 셈 → 글 전체를 한 번만 훑음 (D1 읽기 사용량 절반)
  const countCol = q || game ? ', COUNT(*) OVER () AS total_n' : '';
  const pageRows = async (pg) => (await c.env.DB.prepare(`SELECT id, category, title, excerpt, thumb, game_title, platform, is_private, no_copy, created_at, views, series,
       (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = posts.id AND cm.is_deleted = 0) AS cmt_count${snipCols}${countCol}
     FROM posts ${w} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`).bind(...(q ? [q, q, q] : []), ...params, per, (pg - 1) * per).all()).results;
  let total;
  let posts;
  if (q || game) {
    posts = await pageRows(pageNo);
    if (posts.length) total = posts[0].total_n;
    else {
      // 마지막 쪽보다 뒤를 연 경우(또는 결과 없음): 그때만 따로 세어 마지막 쪽으로
      total = pageNo > 1 ? (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM posts ${w}`).bind(...params).first()).n : 0;
      const last = Math.max(1, Math.ceil(total / per));
      if (total && pageNo > last) { pageNo = last; posts = await pageRows(pageNo); }
    }
  } else {
    // 검색·게임별이 아니면 세어 둔 글 수로 (글 전체를 다시 훑지 않음)
    total = await listTotal(c, cat);
    pageNo = Math.min(pageNo, Math.max(1, Math.ceil(total / per)));
    posts = await pageRows(pageNo);
  }
  const pages = Math.max(1, Math.ceil(total / per));
  // 미리보기 HTML: 검색 중이면 검색어가 나온 문장(앞뒤가 잘렸으면 …, 검색어는 강조). 본문에 없으면(제목에서만 찾음) 원래 요약문
  const previewOf = (r) => {
    if (r.no_copy && !c.session.admin) return ''; // 우클릭 금지 글: 방문자 목록·검색 결과에 본문 일부(요약·검색어 주변 글)를 보이지 않음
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
  // (소설 회차 화면은 회차 목록으로 따로 이동하므로 이 조회는 아래 일반 글 화면에서만)
  const adjacent = () => Promise.all([
    c.env.DB.prepare(`SELECT id, title FROM posts
      WHERE (created_at < ? OR (created_at = ? AND id < ?)) ${vis} ${scope}
      ORDER BY created_at DESC, id DESC LIMIT 1`).bind(post.created_at, post.created_at, post.id, ...scopeArgs).first(),
    c.env.DB.prepare(`SELECT id, title FROM posts
      WHERE (created_at > ? OR (created_at = ? AND id > ?)) ${vis} ${scope}
      ORDER BY created_at ASC, id ASC LIMIT 1`).bind(post.created_at, post.created_at, post.id, ...scopeArgs).first(),
  ]);
  const navSuffix = fromAll ? '&list=all' : '';

  // ---------- 조회수 ----------
  // 관리자 본인과 검색 로봇은 세지 않고, 같은 브라우저에서 24시간 안에 다시 열면 한 번만 셈.
  // 실제로 화면을 받는 요청(GET)만 셈 — 헤더만 묻는 HEAD 요청(링크 검사기 등)은 세지 않음
  let views = parseInt(post.views, 10) || 0;
  let seenCookie = null;
  // 쿠키 site_seen = "글번호-본시각(분, 36진수)" 을 . 으로 이은 것. 글마다 본 시각을 따로 적어 24시간이 지난 글은 다시 셈
  // (예전엔 글 번호만 적고 쿠키 전체 기한을 늘려서, 매일 들르는 사람은 며칠 전에 본 글도 계속 '본 글'로 남았음)
  const nowMin = Math.floor(Date.now() / 60000);
  const seen = (getCookie(c.request, 'site_seen') || '').split('.')
    .map((x) => /^(\d+)-([0-9a-z]{1,8})$/.exec(x)).filter(Boolean)
    .map((m) => [m[1], parseInt(m[2], 36)]).filter(([, t]) => nowMin - t < 24 * 60);
  const ua = c.request.headers.get('User-Agent') || '';
  // (같은 곳(IP)에서 1분에 30번 넘게 새로 세게 하는 요청은 세지 않음: 쿠키 없이 반복 요청해 조회수를 부풀리거나 D1 쓰기 한도를 쓰지 못하게)
  if (c.request.method === 'GET' && !c.session.admin && !NOT_A_VISITOR.test(ua) && ua.length >= 10 && !seen.some(([id]) => id === String(post.id))
    && !tooOften('view', c.request, 30)) {
    await countView(c.env, post.id);
    views += 1;
    seen.push([String(post.id), nowMin]);
    seenCookie = `site_seen=${seen.slice(-50).map(([id, t]) => `${id}-${t.toString(36)}`).join('.')}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${isSecure(c.request) ? '; Secure' : ''}`;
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

  // 우클릭 금지 글: 방문자에게는 본문(글 머리·본문)의 드래그·우클릭·복사를 막음 (site.js·style.css). 관리자는 그대로
  // (브라우저 기능을 막는 것이라 완벽한 복사 방지는 아님: 개발자 도구·화면 캡처 등은 막을 수 없음)
  const noCopy = post.no_copy && !c.session.admin ? ' data-no-copy' : '';

  // ---------- 소설 연재 카테고리: 읽기 화면 ----------
  if (isNovelCat(c.site, post.category)) {
    const np = await episodeParts(c, post);
    const nbody = `<article class="post nv-read"${noCopy} data-series-key="${h(np.seriesKey)}" data-post-id="${post.id}" data-ep-label="${h(np.epLabel)}" data-title="${h(post.title)}">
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
      title: (post.series ? `${post.series} - ` : '') + post.title, desc: post.no_copy ? undefined : post.excerpt, noIndex: !!post.is_private,
      writeCat: post.category, activeCat: fromAll ? '' : post.category, bodyClass: 'novel', ogType: 'article', ogImage: ogImageFor(post),
      serifFont: usesSerif(post.content),
      extraScripts: `<script src="/assets/comments.js?v=${ASSET_VER}"></script>\n<script src="/assets/novel.js?v=${ASSET_VER}"></script>`,
    }, nbody), 200, seenCookie ? { 'Set-Cookie': seenCookie } : {});
  }

  const [prev, next] = await adjacent();
  let card = '';
  if (isGame) {
    card = '<dl class="game-card">';
    if (post.game_title) card += `<div><dt>게임</dt><dd><a href="/?game=${encodeURIComponent(post.game_title)}">${h(post.game_title)}</a></dd></div>`;
    if (post.platform) card += `<div><dt>플랫폼</dt><dd>${h(post.platform)}</dd></div>`;
    if (post.playtime) card += `<div><dt>플레이</dt><dd>${h(post.playtime)}</dd></div>`;
    if (post.rating) card += `<div><dt>평점</dt><dd class="stars" aria-label="5점 만점에 ${post.rating}점">${stars(post.rating)}</dd></div>`;
    card += '</dl>';
  }

  const body = `<article class="post"${noCopy}>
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
    title: post.title, desc: post.no_copy ? undefined : post.excerpt, noIndex: !!post.is_private, writeCat: post.category,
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

// ---------- 에디터 (글쓰기·첫 페이지 편집 공통) ----------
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
    <!-- 내용은 처음엔 이 칸(name=content)으로 보냄 → 편집기(TinyMCE)를 못 불러와도 이 칸에 쓴 HTML 이 그대로 저장됨.
         편집기가 뜨면 editor.js 가 보내는 칸을 위의 content-field 로 바꿈 -->
    <textarea id="editor-area" name="content">${h(content)}</textarea>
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
    game_title: '', platform: '', playtime: '', rating: null, is_private: 0, no_copy: 0, created_at: nowKst(),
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
  ${id ? '' : `<input type="hidden" name="submit_id" value="${c.submitTok || randomHex(16)}">`}
  ${id ? '' : `<input type="hidden" name="created_at_shown" value="${h(post.created_at_shown ?? dtLocal)}">`}
  ${id ? `<input type="hidden" name="base_updated" value="${h(post.updated_at || '')}">
  <input type="hidden" name="base_place" value="${h(post.base_place ?? JSON.stringify([post.category, post.series || '']))}">` : ''}
  <input type="hidden" id="content-field" value="${h(post.content)}">

  ${errors.map((e) => `<p class="error">${h(e)}</p>`).join('')}

  <div class="write-top">
    <select name="category" id="category" aria-label="카테고리">${catOpts}</select>
    <input type="text" name="title" class="title-input" placeholder="제목을 입력하세요" value="${h(post.title)}" required maxlength="255">
  </div>

  <fieldset id="novel-fields" class="game-fields novel-fields">
    <legend>연재 정보</legend>
    <label>작품명<input type="text" name="series" value="${h(post.series || '')}" list="series-list" maxlength="100"></label>
    <label>화수<input type="number" name="episode" value="${post.episode != null ? h(post.episode) : ''}" min="0" max="99999" placeholder="${id ? '비우면 지금 화수 그대로' : '비우면 자동 (다음 화)'}"></label>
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
      <span class="opt-checks">
      <label class="check"><input type="checkbox" name="is_private" value="1" ${post.is_private ? 'checked' : ''}> 비공개</label>
      <label class="check" title="방문자가 이 글의 본문을 드래그·우클릭·복사하지 못하게 합니다 (관리자는 그대로)"><input type="checkbox" name="no_copy" value="1" ${post.no_copy ? 'checked' : ''}> 우클릭 금지</label>
      </span>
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
  const urlId = parseInt(c.url.searchParams.get('id'), 10) || 0; // 글 고치기 화면에서 보냄
  let id = urlId;
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  // 새 글: 글쓰기 화면마다 붙은 일회용 번호(submit_id)를 글에 함께 저장해 둠.
  // 같은 화면에서 또 보낸 저장(느린 연결에서 다시 누름, 저장 뒤 뒤로 가기로 돌아와 고쳐서 다시 저장 등)은
  // 새 글을 또 만들지 않고 "그 번호로 저장된 글"을 고치는 것으로 처리 (회차 번호·작품 정리·작성일도 글 고치기와 똑같이).
  // 그 글을 그사이 지웠으면 새 글로. 다른 글은 건드리지 않음.
  // 단 그 글을 마지막으로 저장한 지 10분이 지났으면, 다시 보낸 저장이 아니라 그 화면(뒤로 가기로 돌아온 화면 등)에 다른 글을 새로 쓴 것으로 보고
  // 새 글로 저장 (예: 1화를 저장한 뒤 뒤로 가서 2화를 써도 1화를 덮어쓰지 않게). 그 글의 번호는 떼어 냄
  const tok = !id && /^[0-9a-f]{32}$/.test(String(f.get('submit_id') || '')) ? String(f.get('submit_id')) : '';
  let staleTokOf = 0;
  if (tok) {
    const ex = await c.env.DB.prepare('SELECT id, updated_at FROM posts WHERE submit_tok = ?').bind(tok).first();
    const tenMinAgo = new Date(Date.now() + 9 * 3600e3 - 10 * 60e3).toISOString().slice(0, 19).replace('T', ' '); // (nowKst 와 같은 모양)
    if (ex && String(ex.updated_at || '') >= tenMinAgo) id = ex.id;
    else if (ex) staleTokOf = ex.id;
  }
  // 글 고치기 화면에서 보냈는데 그 글이 이미 지워졌으면: 404 로 끝내지 않고(쓴 내용을 잃음) 아래에서 새 글 화면으로 다시 보여 줌
  let goneEarly = false;
  // (같은 화면에서 다시 보낸 저장이 가리키는 글이 바로 그사이 지워진 경우도 404 로 끝내지 않고 새 글로 저장)
  let goneAny = false;
  const old = id ? await loadPost(c, id).catch((e) => { if (e instanceof HttpError && e.status === 404) { goneAny = true; goneEarly = !!urlId; return null; } throw e; }) : null;
  if (goneAny) id = 0;
  if (goneEarly) c.url.searchParams.delete('id'); // (아래에서 화면을 다시 그릴 때 지워진 글의 고치기 화면이 아니라 새 글 화면으로)

  const s = (k, max) => mbSubstr(String(f.get(k) ?? '').trim(), max);
  let category = String(f.get('category') ?? '');
  // 존재하는 카테고리이거나, 수정 중인 글의 원래 카테고리만 허용
  const askedCat = category;
  if (!findCat(c.site, category) && !(old && old.category === category)) category = c.site.categories[0].key;
  // (지워진 글의 카테고리까지 없어졌으면 첫 카테고리로 바뀜 → 아래 안내에 덧붙임)
  const catNote = goneEarly && askedCat && askedCat !== category ? ' 원래 카테고리가 없어져 카테고리를 바꿔 두었으니 확인해 주세요.' : '';
  const isGame = !!(findCat(c.site, category) || {}).game;
  const rating = parseInt(f.get('rating'), 10) || 0;
  const dt = String(f.get('created_at') ?? '');
  // 새 글의 작성일 칸에는 글쓰기 화면을 연 시각이 미리 채워져 있음 → 손대지 않았으면 저장하는 지금 시각으로 (오래 쓰다 저장해도 그 시각이 되게)
  // (같은 새 글을 두 번 보내 이미 저장된 글을 고치게 된 경우엔 처음 저장한 시각 그대로. 고치는 글의 화면에는 이 칸이 없음)
  const dtUntouched = f.has('created_at_shown') && dt === String(f.get('created_at_shown'));
  // 오류·"그사이 지워짐"으로 다시 그린 새 글 화면에 실어 보낼 '처음 보여 준 작성일'
  //  - 손대지 않았으면 기본값(다시 그린 화면의 작성일 = 저장 시각) → 다시 저장해도 '손대지 않음'
  //  - 직접 고쳤으면 처음 값 그대로 → 다시 저장해도 고친 날짜가 지켜짐 (예전엔 고친 날짜가 '처음 보여 준 값'이 되어 저장 시각으로 바뀌었음)
  //  - 고치던 글이 지워져 새 글로 바뀌면 빈 값 → 화면에 남은 그 글의 작성일이 지켜짐
  const createdShown = !f.has('created_at_shown') ? '' : dtUntouched ? undefined : String(f.get('created_at_shown'));
  const data = {
    category,
    title: s('title', 255),
    content: String(f.get('content') ?? ''),
    game_title: isGame ? (s('game_title', 255) || null) : null,
    platform: isGame ? (s('platform', 100) || null) : null,
    playtime: isGame ? (s('playtime', 100) || null) : null,
    rating: isGame && rating >= 1 && rating <= 5 ? rating : null,
    is_private: f.get('is_private') ? 1 : 0,
    no_copy: f.get('no_copy') ? 1 : 0,
    // 작성일 칸을 비웠거나 잘못 적었으면: 새 글은 지금, 고치는 글은 원래 작성일 그대로
    // 작성일 칸은 분까지만 보이므로, 고치는 글에서 분까지 같으면 원래 값(초 포함)을 그대로 → 같은 분에 쓴 글끼리 순서가 바뀌지 않게
    // 새 글에서 작성일 칸을 손대지 않았어도 지금
    created_at: !validLocalDateTime(dt) || dtUntouched ? (old ? old.created_at : nowKst())
      : old && String(old.created_at).slice(0, 16) === dt.replace('T', ' ') ? old.created_at
      : dt.replace('T', ' ') + ':00',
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
  c.submitTok = tok; // 입력 오류로 다시 그린 화면도 같은 번호 → 고쳐서 다시 보내도 글이 하나만
  if (goneEarly && errors.length) errors.push('고치던 글은 이미 지워졌습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote);
  // 고치는 글(글 고치기 화면): 이 화면을 열 때의 수정 시각(base_updated). 아래 저장은 지금 DB 의 수정 시각이 이것과 같을 때만 함
  //  (새 글 화면에서 다시 보낸 저장은 확인하지 않음: 그 화면이 처음 만든 글이므로)
  const base = urlId && f.has('base_updated') ? String(f.get('base_updated')) : null;
  // + 그때의 카테고리·작품명(base_place): 작품명 바꾸기·카테고리 주소 바꾸기·카테고리 지우기는 글의 수정 시각을 바꾸지 않으므로 따로 확인
  //   (안 하면 고치기 화면을 연 사이 작품명을 A→B 로 바꾼 경우, 이 회차만 옛 작품명 A 로 떨어져 나감)
  const basePlaceRaw = base != null && f.has('base_place') ? String(f.get('base_place')) : null;
  let basePlace = null;
  try { const v = JSON.parse(basePlaceRaw); if (Array.isArray(v) && v.length === 2) basePlace = [String(v[0]), v[1] == null ? '' : String(v[1])]; } catch { /* 없거나 잘못된 값 → 수정 시각만 확인 */ }
  // 입력 오류로 다시 그린 화면에도 처음 받은 기준(시각·카테고리·작품명)을 그대로 넘김
  //  → 고쳐서 다시 저장할 때도, 그사이 다른 곳에서 고친 내용을 확인 없이 덮어쓰지 않게
  if (errors.length) return writeForm(c, { ...(old || emptyPost(c, category)), ...data, ...(base != null ? { updated_at: base } : {}), base_place: basePlace ? basePlaceRaw : old ? JSON.stringify([old.category, old.series || '']) : undefined, created_at_shown: createdShown }, errors);

  // (화수를 비웠을 때: 같은 작품의 글을 고치는 중이면 원래 화수 그대로 — 같은 화면에서 다시 저장한 새 회차가 그사이 생긴 회차 뒤로 밀리지 않게)
  let autoEp = false;
  if (isNovel && data.episode == null) {
    autoEp = true;
    data.episode = old && old.series === data.series && old.category === category && old.episode != null
      ? old.episode : await nextEpisode(c.env, category, data.series, id);
  }
  data.char_count = countChars(data.content);
  // 태그를 뺀 글자는 한 번만 만들어 요약문과 검색용 본문에 같이 씀
  const text = plainText(data.content);
  data.excerpt = excerpt(text, 200);
  data.body_text = fitSearchText(text, contentBytes);
  data.thumb = await findThumb(c.env, data.content);
  data.updated_at = nowKst();
  if (!id && tok) data.submit_tok = tok; // 새 글에만
  // 글 고치기 화면에서 고치면 일회용 번호는 지움 → 그 뒤에 예전 새 글 화면(오래된 탭·뒤로 가기)에서 다시 저장해도
  // 고친 내용을 예전 내용으로 덮어쓰지 않고 새 글로 저장됨
  else if (urlId) data.submit_tok = null;
  const cols = Object.keys(data);
  const vals = Object.values(data);
  let newId = id;
  // 고치는 글은 base(위)와 지금 DB 의 수정 시각(+ 카테고리·작품명)이 같을 때만 저장 → 다른 창·기기에서 먼저 고친 내용을 모르고 덮어쓰지 않게 (다르면 아래에서 안내)
  // 글 저장과 "글 수 다시 세기" 표시를 한 묶음으로 (카테고리·비공개가 바뀌면 메뉴의 글 수도 바뀌므로)
  const guardSql = base != null ? ` AND updated_at = ?${basePlace ? " AND category = ? AND COALESCE(series, '') = ?" : ''}` : '';
  const guardArgs = base != null ? [base, ...(basePlace || [])] : [];
  const save = id
    ? c.env.DB.prepare(`UPDATE posts SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?${guardSql}`).bind(...vals, id, ...guardArgs)
    : c.env.DB.prepare(`INSERT INTO posts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals);
  // 회차를 다른 작품·카테고리로 옮겼으면, 회차가 하나도 안 남은 원래 작품의 정보도 정리
  const leftSeries = old && old.series && (old.series !== data.series || old.category !== data.category);
  // 이 글이 쓰는 이미지 기록 (비공개 글 사진 보호·안 쓰는 사진 정리용): 글 저장과 같은 묶음으로
  //  기준 확인이 있는 저장은 사진 기록도 같은 조건일 때만 바꿈 (글 저장보다 먼저 실행 — 같은 묶음 안이라 조건 결과가 글 저장과 똑같음)
  //  → 저장을 거절하면 사진 기록도 그대로 (거절된 화면의 내용으로 잠깐이라도 바뀌어 비공개 사진이 공개로 보이는 일이 없게)
  const guardedImgs = !!(id && base != null);
  const imgs = postImagesStmts(c.env, id || null, data.content, data.thumb, data.is_private,
    guardedImgs ? { sql: `EXISTS (SELECT 1 FROM posts WHERE id = ?${guardSql})`, args: [id, ...guardArgs] } : null);
  // 고치려던 글이 저장하는 바로 그사이 지워졌으면(고칠 글이 없음 — 글 고치기 화면이든, 같은 화면에서 다시 보낸 저장이든):
  // 쓴 내용을 그대로 둔 화면을 다시 보여 줌 → 다시 저장하면 새 글. (없는 글로 넘어가 "저장됨"으로 처리하지 않음)
  const goneWhileSaving = async (goneId) => {
    await forgetPostImagesStmt(c.env, goneId).run(); // (방금 묶음이 지워진 글 번호로 남긴 사진 기록을 지움: 그 사진이 공개 글의 것으로 남지 않게)
    c.submitTok = '';
    c.url.searchParams.delete('id'); // (새 글 화면으로 다시 그림)
    return writeForm(c, { ...emptyPost(c, category), ...(old || {}), ...data, id: 0, created_at_shown: createdShown }, ['저장하는 사이 이 글이 지워져 저장하지 못했습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote]);
  };
  if (goneEarly) return goneWhileSaving(urlId);
  let r;
  try {
    const unTok = staleTokOf ? [c.env.DB.prepare('UPDATE posts SET submit_tok = NULL WHERE id = ? AND submit_tok = ?').bind(staleTokOf, tok)] : [];
    // (조건을 건 사진 기록은 글 저장 앞에: 저장 전의 수정 시각으로 확인해야 하므로. 새 글의 사진 기록은 방금 만든 글 번호를 쓰므로 글 저장 뒤에)
    const before = guardedImgs ? imgs : [];
    const after = guardedImgs ? [] : imgs;
    [r] = (await c.env.DB.batch([...unTok, ...before, save, ...after, countsStaleStmt(c.env), ...(leftSeries ? [seriesInfoCleanupStmt(c.env)] : [])])).slice(unTok.length + before.length);
  } catch (e) {
    // 같은 화면에서 거의 동시에 두 번 보낸 저장: 먼저 들어간 쪽이 이 번호를 차지함(같은 번호는 한 글에만)
    // → 이번 내용으로 그 글을 고침 (늦게 온 쪽의 내용이 버려지지 않게)
    const dup = tok && /UNIQUE/i.test(String(e && e.message)) && await c.env.DB.prepare('SELECT id, category, series, episode FROM posts WHERE submit_tok = ?').bind(tok).first();
    if (!dup) throw e;
    // 화수를 비워 자동으로 정했으면: 같은 작품이면 먼저 들어간 쪽의 화수 그대로(이쪽은 그 글이 생긴 뒤에 세어 한 화 뒤로 밀렸을 수 있음),
    // 작품·카테고리를 바꿨으면 바뀐 작품에서 다시 셈
    if (autoEp) data.episode = dup.series === data.series && dup.category === data.category ? dup.episode : await nextEpisode(c.env, category, data.series, dup.id);
    const upd = cols.filter((k) => k !== 'submit_tok');
    const moved = dup.series && (dup.series !== data.series || dup.category !== data.category);
    const [u] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE posts SET ${upd.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...upd.map((k) => data[k]), dup.id),
      ...postImagesStmts(c.env, dup.id, data.content, data.thumb, data.is_private), countsStaleStmt(c.env),
      ...(moved ? [seriesInfoCleanupStmt(c.env)] : []),
    ]);
    if (!u.meta.changes) return goneWhileSaving(dup.id);
    return redirect(`/post?id=${dup.id}#saved`);
  }
  if (id && !r.meta.changes) {
    // 다른 곳에서 먼저 고쳐졌거나(수정 시각이 다름) 그 사이 지워진 글 → 저장하지 않고, 쓴 내용은 그대로 화면에 다시 보여 줌
    // (이 화면은 #saved 로 가지 않으므로 편집기의 임시 저장본도 남음. 다시 저장하면 그때의 최신 글 위에 덮어씀)
    const cur = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
    if (!cur) return goneWhileSaving(id);
    const { updated_at: _u, submit_tok: _t, ...mine } = data; // (수정 시각·일회용 번호는 빼고 쓴 내용만: 다시 그린 화면의 기준 시각은 cur 의 것)
    // 카테고리·작품명은 이 화면에서 손대지 않았으면(또는 카테고리 주소가 바뀌어 찾지 못했으면) 지금 값으로 맞춤
    //  (다른 곳에서 작품명을 바꿨거나 카테고리 주소를 바꾼 경우, 다시 저장해도 옛 이름·첫 카테고리로 옮겨지지 않게)
    if (basePlace && (askedCat === basePlace[0] || askedCat !== category)) mine.category = cur.category;
    if (basePlace && (data.series || '') === basePlace[1]) mine.series = cur.series;
    // (다시 그린 화면의 기준 카테고리·작품명은 지금 DB 값: 이 화면에서 고른 값으로 두면 다음 저장도 계속 "바뀜"으로 거절됨)
    return writeForm(c, { ...cur, ...mine, base_place: JSON.stringify([cur.category, cur.series || '']) }, ['이 글을 연 뒤에 다른 창이나 기기에서(또는 이 화면에서 앞서 저장해) 글이 바뀌었습니다. 아래는 지금 쓰신 내용입니다. 이대로 저장하면 그 사이 바뀐 내용을 덮어씁니다.']);
  }
  if (!id) newId = r.meta.last_row_id;
  return redirect(`/post?id=${newId}#saved`); // #saved: 저장이 끝났다는 표시 → 편집기의 임시 저장본을 지움 (site.js)
}

// ---------- 삭제 ----------
async function deletePost(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/list');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const delId = parseInt(f.get('id'), 10) || 0;
  // 글 삭제 + 그 글의 댓글·사진 기록 + 글 수 다시 세기 표시 + 마지막 회차였다면 그 작품의 정보 정리를 한 묶음으로
  // (중간에 실패해 지운 글의 사진이 계속 "쓰는 중"으로 남아 공개되거나, 댓글만 남는 일이 없게)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(delId),
    deleteCommentsStmt(c.env, delId),
    forgetPostImagesStmt(c.env, delId),
    countsStaleStmt(c.env),
    seriesInfoCleanupStmt(c.env),
  ]);
  // 참고: 본문에 쓰였던 이미지는 R2에 그대로 남습니다.
  return redirect('/list');
}


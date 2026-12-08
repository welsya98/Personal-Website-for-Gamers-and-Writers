// 글러+겜덕후를 위한 무료 개인 홈페이지 — Cloudflare Workers 버전 (D1 = 글·설정, R2 = 이미지, 진입점은 src/worker.js)
import { siteConfig } from './config.js';
import { migrate, SCHEMA_VERSION } from './migrate.js';
import { updateApi, updateNotice, noteVersionChange } from './updater.js';
import { updatePage } from './update-page.js';
import { VERSION } from './version.js';
import { recordError, errorNotice, errorsPage } from './errors.js';
import { h, loadSite, randomHex } from './lib.js';
import { readSession, sessionSecret, readSessionSecret, csrfToken, baseHeaders } from './security.js';
import { HttpError, htmlResponse, redirect, requireAdmin, notFound } from './http.js';
import { settingsForm, settingsSave, cleanImages } from './settings.js';
import { uploadImage, serveUpload } from './uploads.js';
import { login, logout, changePassword, logoutAllDevices } from './auth.js';
import { install } from './install.js';
import { profilePage, profileForm, profileSave } from './profile.js';
import { seriesEdit } from './novel.js';
import { handleComment, unseenComments, notifyHtml, markCommentsSeen } from './comments.js';
import { homePage, homeSave, homeForm } from './home.js';
import { writeSave, deletePost, writeForm } from './write.js';
import { sideCounts, postPage, LIST_PARAMS, listPage } from './posts.js';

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

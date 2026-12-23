// 요청 라우터 (D1 = 글·설정, R2 = 이미지)
import { siteConfig } from './config.js';
import { migrate, SCHEMA_VERSION } from './migrate.js';
import { updateApi, updateNotice, noteVersionChange } from './updater.js';
import { updatePage } from './update-page.js';
import { VERSION } from './version.js';
import { recordError, errorNotice, errorsPage } from './errors.js';
import { h, loadSite, randomHex } from './lib.js';
import { readSession, sessionSecret, readSessionSecret, csrfToken, baseHeaders } from './security.js';
import { HttpError, htmlResponse, redirect, requireAdmin, notFound } from './http.js';
import { settingsForm, settingsSave, cleanImages, deletePickedImages } from './settings.js';
import { uploadImage, serveUpload } from './uploads.js';
import { login, logout, changePassword, logoutAllDevices } from './auth.js';
import { install } from './install.js';
import { profilePage, profileForm, profileSave } from './profile.js';
import { seriesEdit } from './novel.js';
import { handleComment, unseenComments, notifyHtml, markCommentsSeen } from './comments.js';
import { homePage, homeSave, homeForm } from './home.js';
import { writeSave, deletePost, writeForm } from './write.js';
import { newPostsJson, newPostsSave } from './newposts.js';
import { sideCounts, postPage, LIST_PARAMS, listPage } from './posts.js';

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  const cfg = siteConfig(env);
  if (cfg.canonicalHost && url.hostname.endsWith('.workers.dev')) {
    return new Response(null, {
      status: 301,
      // 1시간만 기억: 잘못 설정했다 고쳐도 오래 엉뚱한 곳으로 가지 않게
      headers: baseHeaders({
        Location: `https://${cfg.canonicalHost}${url.pathname}${url.search}`,
        'Cache-Control': 'public, max-age=3600',
      }),
    });
  }

  // nonce: CSP 가 이 표가 붙은 인라인 스크립트만 실행
  const c = {
    request, env, ctx, url, cfg, site: null, session: { admin: false }, csrf: '', nonce: randomHex(16),
  };
  try {
    if (!env.DB) throw new HttpError(500, 'D1 데이터베이스가 연결되지 않았습니다. wrangler.toml 의 DB 바인딩을 확인하세요.');
    if (path.startsWith('/uploads/')) return await serveUpload(c, path);

    // 업데이트 요청은 CPU 를 아끼려고 사이트 설정 전체를 읽지 않음
    if (path.startsWith('/settings/update/')) {
      c.session = await readSession(request, await readSessionSecret(env));
      return await updateApi(c, path.slice('/settings/update/'.length));
    }
    c.site = await loadSite(env);
    // 다시 설치 중인 DB(비밀번호 없음, 구조 번호 있음)에도 적용
    if ((c.site.adminHash !== null || c.site.schemaVersion > 0) && c.site.schemaVersion < SCHEMA_VERSION)
      await migrate(env, c.site.schemaVersion);
    if (c.site.adminHash !== null && c.site.codeVersion !== VERSION) await noteVersionChange(env, c.site.codeVersion);
    c.session = await readSession(request, sessionSecret(c.site));
    c.csrf = await csrfToken(c.session);
    // 메뉴의 글 수: 못 읽어도 화면은 떠야 하므로 오류 무시
    if (!/^\/(new-posts|settings\/new-posts|notifications\/seen|upload|logout|comment|delete|settings\/logout-all|settings\/password|settings\/images\/delete)$/.test(path)) {
      c.side = await sideCounts(c).catch(() => null);
    }
    const m = request.method;

    if (c.session.admin && m === 'GET' && !/^\/(logout|install|upload)/.test(path)) {
      const n = await unseenComments(env);
      if (n) c.notify = notifyHtml(c, n);
      if (path !== '/settings/update') c.updateNotify = updateNotice(c);
      if (path !== '/settings/errors') c.errorNotify = errorNotice(c);
    }

    switch (path) {
      case '/notifications/seen': return await markCommentsSeen(c);
      case '/new-posts':  return await newPostsJson(c);
      case '/':           return LIST_PARAMS.some((k) => url.searchParams.has(k))
        ? await listPage(c) : await homePage(c);
      case '/list':       return await listPage(c);
      case '/home/edit':  return m === 'POST' ? await homeSave(c) : await homeForm(c);
      case '/post':       return await postPage(c);
      case '/write':      return m === 'POST' ? await writeSave(c) : await writeForm(c);
      case '/upload':     return await uploadImage(c);
      case '/delete':     return await deletePost(c);
      case '/comment':    return await handleComment(c);
      case '/about':      return await profilePage(c);
      case '/about/edit': return m === 'POST' ? await profileSave(c) : await profileForm(c);
      case '/settings':   return m === 'POST'
        ? await settingsSave(c) : await settingsForm(c, null, [], url.searchParams.has('saved'));
      case '/settings/logout-all': return await logoutAllDevices(c);
      case '/settings/password': return await changePassword(c);
      case '/settings/new-posts': return await newPostsSave(c);
      case '/settings/images': return await cleanImages(c);
      case '/settings/images/delete': return await deletePickedImages(c);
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
    // 표가 없음: 설치 전일 때만 설치 안내 (설치된 사이트면 일반 오류로 기록)
    if (/no such table/i.test(msg) && !(c.site && c.site.adminHash)) {
      return htmlResponse(c,
        errorPage('데이터베이스 테이블이 없습니다. 처음이라면 <a href="/install">/install</a> 에 접속해 설치를 완료해 주세요.'), 500);
    }
    if (e instanceof HttpError) return htmlResponse(c, errorPage(h(msg)), e.status);
    console.error(e && e.stack || e);
    const rec = recordError(env, url, e);
    ctx.waitUntil(rec);
    return htmlResponse(c,
      errorPage('잠시 후 다시 시도해 주세요. 오류가 계속되면 Cloudflare 대시보드의 로그(Workers 및 Pages → 이 사이트 → 로그)를 확인해 주세요.'), 500);
  }
}

function errorPage(msgHtml) {
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<div style="font-family:sans-serif;max-width:560px;margin:60px auto;padding:0 16px;line-height:1.7">' +
    `<h2>오류가 발생했습니다</h2><p>${msgHtml}</p></div>`;
}

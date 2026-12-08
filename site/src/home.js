import { h, renderContent, errorList, getSetting, setSetting } from './lib.js';
import { redirect, requireAdmin, requireCsrf, page, readForm } from './http.js';
import { editorScripts, TOO_LONG_MSG, editorBlock, MAX_CONTENT_BYTES, byteLen, IMG_MODE_SELECT, editorFormAttrs, usesSerif } from './editor-form.js';

// ---------- 첫 페이지 ----------
// 헤더의 사이트 이름을 누르면 오는 곳. 관리자가 "첫 페이지 편집"에서 에디터로 쓴 내용을 그대로 보여 줌.
// 아직 아무것도 쓰지 않았으면 방문자에게는 빈 페이지, 관리자에게는 편집 안내가 나옴.
// 내용은 settings 의 home_html 에 저장 (용량이 클 수 있어 매 요청 읽는 loadSite 에서는 빼고, 여기서만 읽음)
const HOME_KEY = 'home_html';

export async function homePage(c) {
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

export async function homeForm(c, draft = null, errors = []) {
  requireAdmin(c);
  const content = draft ?? String((await getSetting(c.env, HOME_KEY)) || '');
  const body = `<form id="write-form" method="post" action="/home/edit" autocomplete="off"
      ${editorFormAttrs(c, 'site-draft-home')}>
  <input type="hidden" name="csrf" value="${h(c.csrf)}">
  <input type="hidden" id="content-field" value="${h(content)}">
  <h1 class="home-edit-title">첫 페이지 편집</h1>
  <p class="hint">여기에 쓴 내용이 사이트 첫 페이지(헤더의 사이트 이름을 누르면 오는 곳)에 그대로 나옵니다. 글쓰기와 같은 에디터라 사진·영상·표·접기도 넣을 수 있어요. 모두 지우고 저장하면 빈 페이지가 됩니다.</p>
  ${errorList(errors)}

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

export async function homeSave(c) {
  requireAdmin(c);
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const content = String(f.get('content') ?? '');
  if (byteLen(content) > MAX_CONTENT_BYTES) return homeForm(c, content, [TOO_LONG_MSG]);
  await setSetting(c.env, HOME_KEY, content);
  return redirect('/#saved'); // #saved: 저장이 끝났다는 표시 → 편집기의 임시 저장본을 지움 (site.js)
}

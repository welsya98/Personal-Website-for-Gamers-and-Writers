// 사이트 설정 화면(디자인·프로필·카테고리·관리 탭)과 저장, 안 쓰는 사진 정리
import { ASSET_VER } from './config.js';
import { VERSION } from './version.js';
import {
  h, errorList, findCat, mbSubstr, randomHex, normColor, colorField, DEFAULT_ACCENT, DEFAULT_ACCENT_DARK, BTN_INK, upsertStmt, countsStaleStmt,
  TITLE_FONTS, HAND_FONTS, titleFontOf, subTabs, loadSite, hdPx, HEADER_H, UPLOAD_IMG_RE,
} from './lib.js';
import { titleFontClass } from './layout.js';
import { page, redirect, requireAdmin, requireCsrf, readForm } from './http.js';
import { pwError } from './auth.js';
import { countRows } from './counts.js';
import { newPostsSection } from './newposts.js';
import { findUnusedImages, deleteImages, unusedBundles } from './images.js';

const MAX_CATEGORIES = 30;

// ---------- 사이트 설정 ----------
// 글을 옮길지 정하는 데 쓰므로 세어 둔 값이 아니라 지금 DB 에서 직접 셈
async function postCounts(env) {
  const { results } = await env.DB.prepare('SELECT category, COUNT(*) AS n FROM posts GROUP BY category').all();
  return Object.fromEntries(results.map((r) => [r.category, r.n]));
}
async function shownCounts(c) {
  const out = {};
  for (const r of await countRows(c)) out[r.category] = (out[r.category] || 0) + r.n;
  return out;
}

const SETTINGS_TABS = [['design', '디자인'], ['profile', '프로필'], ['category', '카테고리'], ['manage', '관리']];
const DESIGN_SUBS = [['sitename', '사이트 이름'], ['header', '헤더 이미지'], ['corner', '모서리 장식'], ['favicon', '파비콘'], ['accent', '포인트 색상']];
const MANAGE_SUBS = [['notify', '알림'], ['images', '사진 정리'], ['security', '보안'], ['update', '업데이트']];

const seriesClashMsg = (names) => `옮길 카테고리에 같은 이름의 작품이 있어 실패했습니다: ${names.map((x) => `「${x}」`).join(', ')}`;
const CATS_STALE_MSG = '다른 창에서 카테고리가 수정되었습니다. 아래는 현재 카테고리 목록입니다. 확인한 뒤 다시 저장해 주세요. (카테고리 외 설정은 이 창에서 수정한 그대로입니다)';
// 카테고리 설정의 지문 (화면을 연 뒤 다른 창에서 바뀌었는지 비교용)
const catsBase = (raw) => {
  let x = 0x811c9dc5;
  for (const ch of String(raw ?? '')) { x ^= ch.codePointAt(0); x = Math.imul(x, 0x01000193) >>> 0; }
  return x.toString(16).padStart(8, '0');
};

function hdUploader(name, url, s, cls) {
  return `<div class="hd-up" data-hd-up>
        <input type="hidden" name="${name}" value="${h(url)}">
        <div class="hd-preview${cls}" data-hd-preview ${url ? '' : 'hidden'}>
          <img ${url ? `src="${h(url)}" ` : ''}alt="" data-hd-img data-pos="${h(s.headerPos)}" data-height="${s.headerHPc ? '' : 'auto'}" data-fit="${h(s.headerFit)}">
        </div>
        <div class="cmt-row">
          <label class="btn sm">이미지 업로드<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" data-hd-file hidden></label>
          <button type="button" class="btn sm danger" data-hd-clear ${url ? '' : 'hidden'}>이미지 삭제</button>
          <span class="hint" data-hd-status></span>
        </div>
      </div>`;
}

function accentPreview(name, cls, accent, ink) {
  return `<div class="ac-box${cls}" style="--ac:${accent};--ac-ink:${ink}">
          <small>${name} 미리보기</small>
          <span class="ac-cat">카테고리 이름</span>
          <span class="ac-btn">버튼 미리보기</span>
        </div>`;
}

export async function settingsForm(c, form = null, errors = [], saved = false) {
  requireAdmin(c);
  const counts = await shownCounts(c);
  const s = form || {
    title: c.site.titleSaved ? c.site.title : '', desc: c.site.desc, allLabel: c.site.allLabel,
    profileLabel: c.site.profileLabel, profileEnabled: c.site.profileEnabled, categories: c.site.categories,
    favicon: c.site.favicon,
    titleAlign: c.site.titleAlign, titleFont: c.site.titleFont, titleBold: c.site.titleBold,
    titleWave: c.site.titleWave, titleWaveColor: c.site.titleWaveColor, headerCorner: c.site.headerCorner,
    headerImage: c.site.headerImage, headerDarkOn: c.site.headerDarkOn, headerImageDark: c.site.headerImageDark,
    headerHPc: c.site.headerHPc, headerHM: c.site.headerHM, headerPos: c.site.headerPos, headerFit: c.site.headerFit,
    accentColor: c.site.accentColor, btnInkLight: c.site.btnInkLight, btnInkDark: c.site.btnInkDark,
  };
  const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${label}</option>`;
  const known = new Set(c.site.categories.map((x) => x.key));
  const orphan = Object.entries(counts).filter(([k]) => !known.has(k)).reduce((a, [, n]) => a + n, 0);

  const rows = s.categories.map((x) => `
      <li class="cat-row" data-key="${h(x.key)}" data-count="${counts[x.key] || 0}">
        <span class="cat-move">
          <button type="button" class="icon-btn sm" data-act="up" aria-label="위로">▲</button>
          <button type="button" class="icon-btn sm" data-act="down" aria-label="아래로">▼</button>
        </span>
        <input type="text" class="cat-name" value="${h(x.name)}" maxlength="30" required pattern=".*\\S.*" title="카테고리 이름을 입력하세요. (공백만 입력할 수 없습니다)" aria-label="카테고리 이름">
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
  const body = `<div class="form-page settings-page set-main" data-settings-tabs data-tab="${tab}">
  <h1>설정</h1>
  ${saved ? '<p class="notice">저장했습니다.</p>' : ''}
  ${errorList(errors)}
  <form id="settings-form" method="post" action="/settings" class="stack" autocomplete="off">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <!-- 카테고리 목록: 스크립트가 저장 직전에 화면의 목록으로 채움. 스크립트가 없으면 지금 목록 그대로 보냄(카테고리는 바뀌지 않음) -->
    <input type="hidden" name="categories_json" id="categories-json" value="${h(JSON.stringify(s.categories.map((x) => ({ key: x.key, name: x.name, game: !!x.game, novel: !!x.novel }))))}">
    <!-- 이 화면을 그릴 때 DB 에 있던 카테고리 목록 전체(주소·이름·게임·웹소설 표시)의 지문: 저장할 때 그 사이 다른 창에서 카테고리가 바뀌었는지 확인 (settingsSave 의 catsBase) -->
    <input type="hidden" name="cats_base" value="${h(catsBase(c.site.categoriesRaw))}">
    <input type="hidden" name="tab" value="${tab}" data-tab-input>

    <div class="set-site">
      <label><b>사이트 제목</b>
        <input type="text" name="site_title" value="${h(s.title)}" maxlength="60" required>
      </label>
      <label><b>사이트 설명</b> <small>검색 결과·링크 미리보기에 쓰입니다.</small>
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
      <p class="hint lead">헤더에 표시되는 사이트 이름의 모양입니다. 이름은 맨 위 <b>사이트 제목</b>에서 변경합니다.</p>
      <label><b>사이트 이름 정렬</b>
        <select name="title_align">
          ${opt('left', s.titleAlign, '왼쪽')}${opt('center', s.titleAlign, '가운데')}${opt('right', s.titleAlign, '오른쪽')}
        </select>
      </label>
      <label class="mt20"><b>사이트 이름 글꼴</b>
        <select name="title_font" data-tf-select data-hand="${HAND_FONTS.join(' ')}">
          ${TITLE_FONTS.map(([k, label]) => opt(k, s.titleFont, label)).join('')}
        </select>
      </label>
      <label class="check mt20"><input type="checkbox" name="title_bold" value="1" data-tb-check ${s.titleBold ? 'checked' : ''}> 굵게</label>
      <div class="tw-row">
        <label class="check"><input type="checkbox" name="title_wave" value="1" data-tw-check ${s.titleWave ? 'checked' : ''}> 물결 밑줄</label>
        <select name="title_wave_color" data-twc-select aria-label="물결 밑줄 색">
          ${opt('accent', s.titleWaveColor, '포인트 색상')}${opt('text', s.titleWaveColor, '사이트 이름 색상')}
        </select>
      </div>
      <p class="tf-sample${titleFontClass(s.titleFont, s.titleBold, s.titleWave, s.titleWaveColor)}" data-tf-sample aria-label="사이트 이름 미리보기"><em data-tf-text>${h(s.title)}</em></p>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-header" role="tabpanel" aria-labelledby="sub-header" data-subpanel="header">
    <section class="set-group" id="header-image">
      <h2 class="nojs-only">헤더 이미지</h2>
      <p class="hint lead">사이트 최상단에 표시되는 이미지입니다. <b>채우기</b>는 가로 폭에 맞추어 이미지를 늘립니다. <b>원본 크기</b>는 늘리지 않고 화면 왼쪽 상단에 붙입니다.<br>
        움직이는 이미지(움짤, GIF)는 재생되지 않습니다.</p>
      ${hdUploader('header_image', s.headerImage, s, '')}
      <label class="check mt20"><input type="checkbox" name="header_dark_on" value="1" data-hd-dark-on ${s.headerDarkOn ? 'checked' : ''}> 다크 모드에서는 다른 이미지 쓰기</label>
      <div class="hd-dark-box" data-hd-dark-box ${s.headerDarkOn ? '' : 'hidden'}>
        <p class="hint">다크 모드에서 기본 헤더 이미지 대신 표시될 이미지입니다.<br>
          기능을 켠 채로 새로운 이미지를 등록하지 않을 시, 다크 모드에서는 모서리 장식이 표시됩니다. 모서리 장식을 꺼 두면 아무것도 표시되지 않습니다.</p>
        ${hdUploader('header_image_dark', s.headerImageDark, s, ' dark')}
      </div>
      <label class="mt28"><b>크기</b>
        <select name="header_fit" data-hd-fit>
          ${opt('cover', s.headerFit, '채우기 (가로 폭에 맞춤)')}${opt('orig', s.headerFit, '원본 크기 (왼쪽 상단에 붙임)')}
        </select>
      </label>
      <div class="hd-h-row mt20">
        <label><b>높이 · PC</b>
          <span class="px-input"><input type="number" name="header_h_pc" value="${h(s.headerHPc)}" min="20" max="1000" step="1" inputmode="numeric" data-hd-hpc><span>px</span></span>
        </label>
        <label><b>높이 · 모바일</b>
          <span class="px-input"><input type="number" name="header_h_m" value="${h(s.headerHM)}" min="20" max="1000" step="1" inputmode="numeric"><span>px</span></span>
        </label>
      </div>
      <p class="hint">20~1000 사이의 숫자를 입력해 주세요. 비워 두면 헤더 이미지의 비율 그대로 표시되고, 헤더 이미지가 없을 시 PC ${HEADER_H.pc}px · 모바일 ${HEADER_H.m}px로 설정됩니다.<br>
        너무 작은 값을 입력 시 사이트 이름이 잘릴 수 있습니다. (PC 70px · 모바일 45px 권장)</p>
      <label class="mt28" data-hd-pos-row ${s.headerFit === 'orig' ? 'hidden' : ''}><b>사진 표시 위치</b> <small>높이에 맞추어 잘릴 때 남길 부분</small>
        <select name="header_pos" data-hd-pos>
          ${opt('top', s.headerPos, '위쪽')}${opt('center', s.headerPos, '가운데')}${opt('bottom', s.headerPos, '아래쪽')}
        </select>
      </label>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-corner" role="tabpanel" aria-labelledby="sub-corner" data-subpanel="corner">
    <section class="set-group" id="corner">
      <h2 class="nojs-only">모서리 장식</h2>
      <p class="hint lead">화면 왼쪽 위 구석에 붙는 접힌 종이 모양 장식입니다. 라이트 모드와 다크 모드에서 각각 어울리는 그림이 나옵니다.<br>
        헤더 이미지를 등록 시 장식 대신 등록한 이미지가 표시됩니다.</p>
      <label class="check"><input type="checkbox" name="header_corner" value="1" ${s.headerCorner ? 'checked' : ''}> 왼쪽 위 모서리 장식 표시</label>
      <div class="corner-preview" aria-label="모서리 장식 미리보기">
        <span class="corner-box"><img src="/assets/header/transparent.png?v=${ASSET_VER}" alt="" width="100" height="100"><small>라이트 모드</small></span>
        <span class="corner-box dark"><img src="/assets/header/dark.png?v=${ASSET_VER}" alt="" width="100" height="100"><small>다크 모드</small></span>
      </div>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-favicon" role="tabpanel" aria-labelledby="sub-favicon" data-subpanel="favicon">
    <section class="set-group" id="favicon">
      <h2 class="nojs-only">파비콘</h2>
      <p class="hint lead">브라우저 탭·즐겨찾기·휴대폰 홈 화면에 표시되는 아이콘입니다.<br>
        정사각형이 아닌 이미지는 가운데를 잘라 등록합니다. 192x192 PNG로 변환되며, 192px 이상의 이미지가 가장 선명합니다.<br><br>
        ⚠️ 변경 뒤 브라우저에 예전 아이콘이 남을 수 있습니다. 바로 바뀌지 않을 시 새로고침하거나, 새 탭으로 접속해 주세요.</p>
      <input type="hidden" name="favicon" value="${h(s.favicon || '')}">
      <div class="fav-preview" data-fav-preview>
        <span class="fav-tab"><img src="${h(s.favicon)}" alt="" width="16" height="16" data-fav-img ${s.favicon ? '' : 'hidden'}><span>${h(c.site.title)}</span></span>
        <img class="fav-big" src="${h(s.favicon)}" alt="파비콘 미리보기" width="64" height="64" data-fav-img ${s.favicon ? '' : 'hidden'}>
        <span class="hint" data-fav-default ${s.favicon ? 'hidden' : ''}>등록된 파비콘이 없습니다.</span>
      </div>
      <div class="cmt-row">
        <label class="btn sm">이미지 업로드<input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" data-fav-file hidden></label>
        <button type="button" class="btn sm danger" data-fav-clear ${s.favicon ? '' : 'hidden'}>파비콘 삭제</button>
        <span class="hint" data-fav-status></span>
      </div>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="sub-panel" id="subpanel-accent" role="tabpanel" aria-labelledby="sub-accent" data-subpanel="accent">
    <section class="set-group" id="accent-color">
      <h2 class="nojs-only">포인트 색상</h2>
      <p class="hint lead">카테고리 이름·글 수·링크 등 사이트 곳곳에 적용되는 강조 색입니다. 다크 모드에서는 조금 더 밝게 표시됩니다.</p>
      ${colorField('accent_color', s.accentColor || DEFAULT_ACCENT, DEFAULT_ACCENT)}
      <div class="ac-row mt20">
        <label><b>버튼 글자색 · 라이트 모드</b>
          <select name="btn_ink_light" data-ink-light>${opt('light', s.btnInkLight, '밝게')}${opt('dark', s.btnInkLight, '어둡게')}</select>
        </label>
        <label><b>버튼 글자색 · 다크 모드</b>
          <select name="btn_ink_dark" data-ink-dark>${opt('light', s.btnInkDark, '밝게')}${opt('dark', s.btnInkDark, '어둡게')}</select>
        </label>
      </div>
      <!-- 보고 있는 모드와 상관없이 두 상자는 늘 각자의 색으로 보임 -->
      <div class="ac-row mt20" data-ac-prev data-inks="${h(JSON.stringify(BTN_INK))}" data-default-dark="${DEFAULT_ACCENT_DARK}">
        ${accentPreview('라이트 모드', '', s.accentColor || DEFAULT_ACCENT, BTN_INK[s.btnInkLight])}
        ${accentPreview('다크 모드', ' dark', s.accentColor && s.accentColor !== DEFAULT_ACCENT ? `color-mix(in srgb,${s.accentColor} 60%,#fff)` : DEFAULT_ACCENT_DARK, BTN_INK[s.btnInkDark])}
      </div>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>
    </div>

    <div class="tab-panel" id="panel-profile" role="tabpanel" aria-labelledby="tab-profile" data-panel="profile">
    <section class="set-group">
      <h2 class="nojs-only">프로필 페이지</h2>
      <p class="hint lead pf-note">프로필 페이지의 모든 항목이 비어 있을 시, 방문자에게는 프로필 메뉴 버튼이 보이지 않습니다. (관리자에게는 보입니다)<br>
        프로필 내용은 <a href="/about">프로필 페이지</a> 오른쪽 상단의 <a class="btn sm" href="/about/edit">프로필 페이지 편집</a> 버튼으로 수정합니다.</p>
      <label class="check"><input type="checkbox" name="profile_enabled" value="1" ${s.profileEnabled ? 'checked' : ''}> 카테고리 위 프로필 메뉴 표시</label>
      <label class="mt20"><b>메뉴 이름</b>
        <input type="text" name="profile_label" value="${h(s.profileLabel)}" maxlength="20" placeholder="프로필">
      </label>
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="tab-panel" id="panel-category" role="tabpanel" aria-labelledby="tab-category" data-panel="category">
    <section class="set-group">
      <h2 class="nojs-only">카테고리</h2>
      <label><b>전체 글 메뉴 이름</b>
        <input type="text" name="all_label" value="${h(s.allLabel)}" maxlength="20" placeholder="전체">
      </label>
      <h3 class="cat-h mt28">카테고리 편집</h3>
      <ul class="cat-list" id="cat-list" data-removed="${s.removed || 0}" data-move="${Number.isInteger(s.moveTo) ? s.moveTo : ''}">${rows}
      </ul>
      <button type="button" class="btn" id="cat-add">+ 카테고리 추가</button>
      <p class="hint"><b>게임 정보</b>에 체크한 카테고리는 글 작성 시 게임명·플랫폼·플레이 시간·평점을 입력할 수 있습니다.<br>
        <b>소설 연재</b>에 체크한 카테고리는 작품 목록 → 목차 → 회차 순으로 표시되며, 글 작성 시 작품명·화수를 입력할 수 있습니다.</p>
      <label id="move-wrap"><b>카테고리 삭제 시 글을 옮길 곳</b>
        <select name="move_to" id="move-to"></select>
      </label>
      ${orphan ? `<p class="hint orphan-note">카테고리가 없는 글이 ${orphan}개 있습니다. 저장하면 위에서 선택한 카테고리로 옮겨집니다.</p>` : ''}
      <p class="hint save-note">변경 뒤 <b>저장</b> 버튼을 눌러야 사이트에 적용됩니다.</p>
    </section>
    </div>

    <div class="actions" data-save-actions>
      <a class="btn" href="/">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </form>

  <div class="tab-panel" id="panel-manage" role="tabpanel" aria-labelledby="tab-manage" data-panel="manage">
  ${subTabs(MANAGE_SUBS, '관리 설정 메뉴',
    c.url.searchParams.has('newposts') ? 'notify' : ['loggedout', 'pwchanged', 'pwerr'].some((k) => c.url.searchParams.has(k)) ? 'security' : '')}
  <div class="sub-panel" id="subpanel-notify" role="tabpanel" aria-labelledby="sub-notify" data-subpanel="notify">
  ${newPostsSection(c)}
  </div>

  <div class="sub-panel" id="subpanel-images" role="tabpanel" aria-labelledby="sub-images" data-subpanel="images">
  <section class="set-group" id="images">
    <h2 class="nojs-only">사진 정리</h2>
    <p class="hint lead">게시물을 삭제하거나 본문에서 뺀 사진도 저장소(R2)에는 남습니다. 어느 페이지에서도 쓰지 않는 사진을 찾아 삭제할 수 있습니다.</p>
    <p class="set-btns"><a class="btn" href="/settings/images">안 쓰는 사진 찾기</a></p>
  </section>
  </div>

  <div class="sub-panel" id="subpanel-update" role="tabpanel" aria-labelledby="sub-update" data-subpanel="update">
  <section class="set-group" id="update">
    <h2 class="nojs-only">업데이트</h2>
    <p class="hint lead">지금 버전: <b>${h(VERSION)}</b>. 새 버전이 나왔는지 확인하고, 버튼 하나로 설치할 수 있습니다. 글·사진·설정은 그대로 남습니다.</p>
    <p class="set-btns"><a class="btn" href="/settings/update">업데이트 확인</a> <a class="btn" href="/settings/errors">서버 오류 기록</a></p>
  </section>
  </div>

  <div class="sub-panel" id="subpanel-security" role="tabpanel" aria-labelledby="sub-security" data-subpanel="security">
  <section class="set-group" id="security">
    <h2>로그아웃</h2>
    ${c.url.searchParams.has('loggedout') ? '<p class="notice">다른 모든 기기에서 로그아웃되었습니다. 이 기기는 로그인 상태가 유지됩니다.</p>' : ''}
    <p class="hint lead">PC방·타인의 기기 등에서 로그인해 두고 잊었을 때 사용하세요.</p>
    <noscript><form method="post" action="/logout" class="logout-all"><input type="hidden" name="csrf" value="${h(c.csrf)}"><button type="submit" class="btn">이 브라우저에서만 로그아웃</button></form></noscript>
    <form method="post" action="/settings/logout-all" class="logout-all">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <button type="submit" class="btn" name="keep_this" value="1" data-confirm="이 기기를 제외한 다른 모든 기기에서 로그아웃하시겠습니까?">다른 모든 기기에서 로그아웃</button>
      <button type="submit" class="btn danger" name="keep_this" value="0" data-confirm="이 기기를 포함한 모든 기기에서 로그아웃하시겠습니까?">이 기기 포함 모두 로그아웃</button>
    </form>
  </section>
  <section class="set-group" id="password">
    <h2>비밀번호 변경</h2>
    <p class="hint lead">비밀번호 변경 시 다른 모든 기기가 로그아웃되고, 이 기기만 로그인 상태가 유지됩니다.<br><br>
      ⚠️ 현재 비밀번호를 10분 안에 5번 틀릴 시 10분 동안 변경할 수 없습니다.</p>
    ${c.url.searchParams.has('pwchanged') ? '<p class="notice">비밀번호를 변경했습니다. 다른 기기는 모두 로그아웃되었고, 이 기기는 로그인 상태가 유지됩니다.</p>' : ''}
    ${pwError(c.url.searchParams.get('pwerr')) ? `<p class="error">${pwError(c.url.searchParams.get('pwerr'))}</p>` : ''}
    <form method="post" action="/settings/password" class="stack pw-form">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <label><b>현재 비밀번호</b>
        <input type="password" name="current" required autocomplete="current-password">
      </label>
      <label><b>새 비밀번호</b> <small>8자 이상</small>
        <input type="password" name="password" required minlength="8" autocomplete="new-password">
      </label>
      <label><b>새 비밀번호 확인</b>
        <input type="password" name="password2" required minlength="8" autocomplete="new-password">
      </label>
      <div><button type="submit" class="btn">비밀번호 변경</button></div>
    </form>
  </section>
  </div>
  </div>
</div>`;
  return page(c, {
    title: '설정', noIndex: true, editPage: true, mainClass: 'container',
    extraStyles: HAND_FONTS.map((k) => `<link rel="stylesheet" href="/assets/fonts/nanum/${k}.css?v=${ASSET_VER}">`)
      .join('\n'),
    extraScripts: `<script src="/assets/settings.js?v=${ASSET_VER}"></script>`,
  }, body);
}

export async function settingsSave(c) {
  requireAdmin(c);
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const str = (k, max) => mbSubstr(String(f.get(k) ?? '').trim().replace(/\s+/g, ' '), max);

  const errors = [];
  let input = [];
  try { input = JSON.parse(String(f.get('categories_json') || '[]')); } catch { input = null; }
  if (!Array.isArray(input)) { errors.push('카테고리 정보를 읽지 못했습니다. 페이지를 새로고침한 뒤 다시 시도해 주세요.'); input = []; }

  const CODE_KEY = /^c[0-9a-f]{8}$/;
  const used = new Set();
  const renames = {};
  const cats = [];
  const shown = []; // 저장 실패 시 다시 그릴 목록: 바꾸려던 주소는 원래대로 (안 그러면 다시 저장할 때 글이 엉뚱하게 옮겨짐)
  if (input.length > MAX_CATEGORIES) errors.push(`카테고리는 ${MAX_CATEGORIES}개까지 만들 수 있습니다.`);
  const catAt = []; // 줄 번호 기준 (빈 줄을 건너뛰어도 "옮길 곳" 번호가 밀리지 않게)
  const seenOld = new Set();
  for (const x of input.slice(0, MAX_CATEGORIES)) {
    const name = mbSubstr(String(x && x.name || '').trim().replace(/\s+/g, ' '), 30);
    catAt.push(null);
    if (!name) continue;
    const oldKey = String(x.key || '');
    let key = oldKey;
    if (!CODE_KEY.test(key) || used.has(key)) {
      do { key = 'c' + randomHex(4); } while (used.has(key));
      // 같은 주소가 두 줄이면(조작된 요청) 두 번째는 새 카테고리 (첫 줄의 글이 전부 옮겨지지 않게)
      if (!seenOld.has(oldKey) && /^[a-z0-9_-]{1,40}$/i.test(oldKey) && findCat(c.site, oldKey)) renames[oldKey] = key;
    }
    seenOld.add(oldKey);
    used.add(key);
    cats.push({ key, name, game: !!x.game && !x.novel, novel: !!x.novel });
    shown.push({ ...cats[cats.length - 1], key: renames[oldKey] === key ? oldKey : key });
    catAt[catAt.length - 1] = cats[cats.length - 1];
  }
  if (!cats.length) errors.push('카테고리는 하나 이상 있어야 합니다.');

  const hdIn = (k) => String(f.get(k) ?? '').trim();
  const hdImage = (k) => (UPLOAD_IMG_RE.test(hdIn(k)) ? hdIn(k) : '');
  const form = {
    title: str('site_title', 60), desc: str('site_desc', 160),
    allLabel: str('all_label', 20) || '전체', profileLabel: str('profile_label', 20) || '프로필',
    profileEnabled: !!f.get('profile_enabled'),
    categories: cats.length ? shown : c.site.categories,
    favicon: /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.png$/.test(String(f.get('favicon') || ''))
      ? String(f.get('favicon')) : '',
    titleAlign: ['center', 'right'].includes(String(f.get('title_align'))) ? String(f.get('title_align')) : 'left',
    titleFont: titleFontOf(String(f.get('title_font'))),
    titleBold: !!f.get('title_bold'),
    titleWave: !!f.get('title_wave'),
    titleWaveColor: f.get('title_wave_color') === 'text' ? 'text' : 'accent',
    headerCorner: !!f.get('header_corner'),
    headerImage: hdImage('header_image'),
    headerDarkOn: !!f.get('header_dark_on'),
    headerImageDark: hdImage('header_image_dark'),
    headerHPc: hdIn('header_h_pc'),
    headerHM: hdIn('header_h_m'),
    headerPos: ['top', 'bottom'].includes(hdIn('header_pos')) ? hdIn('header_pos') : 'center',
    headerFit: hdIn('header_fit') === 'orig' ? 'orig' : 'cover',
    accentColor: normColor(f.get('accent_color')),
    btnInkLight: f.get('btn_ink_light') === 'dark' ? 'dark' : 'light',
    btnInkDark: f.get('btn_ink_dark') === 'light' ? 'light' : 'dark',
    tab: SETTINGS_TABS.some(([k]) => k === f.get('tab')) ? String(f.get('tab')) : 'design',
  };
  if (String(f.get('accent_color') || '').trim() && !form.accentColor)
    errors.push('색상 코드는 #7044C4처럼 HEX 형식으로 입력해 주세요. (# 뒤에 숫자 0~9·영문 A~F 6자리)');
  if ([form.headerHPc, form.headerHM].some((v) => v && !hdPx(v))) errors.push('헤더 높이는 20~1000 사이의 숫자로 입력해 주세요.');
  if (!form.title) errors.push('사이트 제목을 입력하세요.');
  // 다른 창에서 카테고리가 바뀌었으면 지금 목록으로 다시 고르게 함 (새 카테고리의 글이 옮겨지지 않게)
  const catsStale = f.has('cats_base') && String(f.get('cats_base')) !== catsBase(c.site.categoriesRaw);
  if (catsStale) {
    errors.unshift(CATS_STALE_MSG);
    form.categories = c.site.categories;
  }
  const redraw = async (errs) => {
    const counts = await postCounts(c.env);
    const shownKeys = new Set(form.categories.map((x) => x.key));
    form.removed = c.site.categories.filter((x) => !shownKeys.has(x.key)).reduce((a, x) => a + (counts[x.key] || 0), 0);
    const mv = parseInt(f.get('move_to'), 10);
    form.moveTo = Number.isInteger(mv) && !catsStale ? mv : null;
    return settingsForm(c, form, errs);
  };
  if (errors.length) return redraw(errors);

  const counts = await postCounts(c.env);
  const keep = new Set(cats.map((x) => x.key));
  const orphanKeys = Object.keys(counts).filter((k) => !keep.has(k) && !renames[k]);
  const moveIdx = parseInt(f.get('move_to'), 10);
  const target = (catAt[moveIdx] || cats[0]).key;
  // 지우는 카테고리와 옮길 카테고리에 같은 이름 작품이 있으면 멈춤 (회차가 한 작품으로 합쳐지고 한쪽 작품 정보가 지워짐)
  const clashFrom = JSON.stringify([...orphanKeys, Object.keys(renames).find((k) => renames[k] === target) || target]);
  const clashSql = `SELECT name FROM (SELECT category, series AS name FROM posts WHERE series IS NOT NULL AND series != ''
    UNION SELECT category, name FROM series_info) WHERE category IN (SELECT value FROM json_each(?))
    GROUP BY name HAVING COUNT(DISTINCT category) > 1`;

  const stmts = [
    // 카테고리가 그 사이 바뀌었으면 json() 오류로 묶음 전체 취소 (D1 batch 는 한 트랜잭션) → catch 에서 다시 그림
    c.env.DB.prepare("SELECT CASE WHEN (SELECT v FROM settings WHERE k = 'categories') IS ? THEN 1 ELSE json('stale categories') END")
      .bind(c.site.categoriesRaw),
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
    upsertStmt(c.env, 'header_image', form.headerImage),
    upsertStmt(c.env, 'header_dark_on', form.headerDarkOn ? '1' : '0'),
    upsertStmt(c.env, 'header_image_dark', form.headerImageDark),
    upsertStmt(c.env, 'header_h_pc', String(hdPx(form.headerHPc))),
    upsertStmt(c.env, 'header_h_m', String(hdPx(form.headerHM))),
    upsertStmt(c.env, 'header_pos', form.headerPos),
    upsertStmt(c.env, 'header_fit', form.headerFit),
    upsertStmt(c.env, 'accent_color', form.accentColor && form.accentColor !== DEFAULT_ACCENT ? form.accentColor : ''),
    upsertStmt(c.env, 'btn_ink_light', form.btnInkLight),
    upsertStmt(c.env, 'btn_ink_dark', form.btnInkDark),
  ];
  for (const [oldKey, newKey] of Object.entries(renames)) {
    stmts.push(c.env.DB.prepare('UPDATE posts SET category = ?, submit_tok = NULL WHERE category = ?')
      .bind(newKey, oldKey));
    stmts.push(c.env.DB.prepare('UPDATE series_info SET category = ? WHERE category = ?').bind(newKey, oldKey));
  }
  // D1 은 한 문장에 값을 100개까지만 받으므로 90개씩
  for (let i = 0; i < orphanKeys.length; i += 90) {
    const part = orphanKeys.slice(i, i + 90);
    const inList = part.map(() => '?').join(', ');
    stmts.push(c.env.DB.prepare(`UPDATE posts SET category = ?, submit_tok = NULL WHERE category IN (${inList})`)
      .bind(target, ...part));
    stmts.push(c.env.DB.prepare(`UPDATE OR IGNORE series_info SET category = ? WHERE category IN (${inList})`)
      .bind(target, ...part));
  }
  const keepKeys = cats.map((x) => x.key);
  stmts.push(c.env.DB.prepare(`DELETE FROM series_info WHERE category NOT IN (${keepKeys.map(() => '?').join(', ')})`)
    .bind(...keepKeys));
  stmts.push(countsStaleStmt(c.env));
  // 검사도 같은 batch 안에서 (옮기는 사이에 같은 이름 작품이 생겨도 합쳐지지 않게)
  if (orphanKeys.length) stmts.splice(1, 0, c.env.DB.prepare(`SELECT CASE WHEN EXISTS (${clashSql}) THEN json('series clash') ELSE 1 END`).bind(clashFrom));
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    if (!/malformed JSON/i.test(String(e && e.message))) throw e;
    const now = await loadSite(c.env);
    if (now.categoriesRaw === c.site.categoriesRaw) {
      const { results } = await c.env.DB.prepare(clashSql + ' LIMIT 5').bind(clashFrom).all();
      if (results.length) return redraw([seriesClashMsg(results.map((x) => x.name))]);
    }
    c.site = now;
    form.categories = now.categories;
    form.moveTo = null;
    form.removed = 0;
    return settingsForm(c, form, [CATS_STALE_MSG]);
  }
  return redirect(`/settings?saved=1#${form.tab}`);
}

const CLEAN_PAGE = 100;
const CLEAN_PAGE_PHONE = 30;

const fmtSize = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB'
  : Math.max(1, Math.round(n / 1024)) + 'KB');
async function bundlesNow(env) {
  const all = new Set();
  return unusedBundles(await findUnusedImages(env, all), all);
}

// 선택 삭제는 v1.5.2 이하가 모르는 주소로 받음
// (되돌린 뒤나 배포가 퍼지는 동안 예전 코드가 받으면 404라 아무것도 안 지움. 예전 코드는 고른 것과 상관없이 전부 지움)
export async function deletePickedImages(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/settings/images');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const picked = new Set(f.getAll('pick'));
  // 고른 묶음만, 지우기 직전에 다시 계산한 목록과 대조 (그 사이 글에 쓰인 사진은 빠짐)
  const gone = picked.size ? (await bundlesNow(c.env)).filter((b) => picked.has(b.name)) : [];
  await deleteImages(c.env, gone.flatMap((b) => b.keys));
  const after = String(f.get('after') || '');
  return redirect(`/settings/images?deleted=${gone.length}&picked=${picked.size}&bytes=${gone.reduce((a, b) => a + b.size, 0)}`
    + (after ? '&after=' + encodeURIComponent(after) : ''));
}

export async function cleanImages(c) {
  requireAdmin(c);
  // 예전 화면(「모두 지우기」)이 보낸 요청: 지우지 않음
  if (c.request.method === 'POST') return redirect('/settings/images?stale=1');
  const num = (k) => { const v = c.url.searchParams.get(k) || ''; return /^\d{1,9}$/.test(v) ? Number(v) : -1; };
  const deleted = num('deleted');
  const skipped = deleted >= 0 ? num('picked') - deleted : 0;
  const done = c.url.searchParams.has('stale') ? '「사진 정리」 페이지가 바뀌어 아무것도 지우지 않았습니다. 재시도해 주세요.'
    : deleted === 0 && num('picked') === 0 ? '선택한 사진이 없습니다.'
    : deleted >= 0 ? `사진 ${deleted}장(${fmtSize(parseInt(c.url.searchParams.get('bytes'), 10) || 0)})을 삭제했습니다.`
    : '';
  const failed = skipped >= 1 ? `선택한 사진 중 ${skipped}장은 글에 쓰이거나, 이미 지워져 지우지 못했습니다.` : '';
  const bundles = await bundlesNow(c.env);
  const total = bundles.reduce((a, b) => a + b.size, 0);
  let after = c.url.searchParams.get('after') || '';
  let from = after ? bundles.findIndex((b) => b.name > after) : 0;
  // 지우고 돌아온 쪽이 비었으면 첫 쪽
  if (from < 0 && deleted >= 0) { after = ''; from = 0; }
  // 휴대폰은 한 쪽을 짧게 (지우기 버튼까지 덜 내려가게)
  const per = /Mobi/i.test(c.request.headers.get('User-Agent') || '') ? CLEAN_PAGE_PHONE : CLEAN_PAGE;
  const shown = from < 0 ? [] : bundles.slice(from, from + per);
  const last = shown.length ? shown[shown.length - 1].name : '';
  const more = from >= 0 && from + per < bundles.length;
  const nav = (after || more) ? `<p class="img-pager">${after ? '<a class="btn" href="/settings/images">처음으로</a>' : ''}${more ? `<a class="btn next" href="/settings/images?after=${encodeURIComponent(last)}">다음 ${per}장</a>` : ''}</p>` : '';

  const body = `<div class="form-page settings-page">
  <h1>사진 정리</h1>
  ${done && !(deleted === 0 && failed) ? `<p class="notice">${h(done)}</p>` : ''}
  ${failed ? `<p class="notice">${h(failed)}</p>` : ''}
  <p class="hint">어느 페이지에서도 쓰지 않는 사진입니다. 임시 저장글의 첨부 사진도 포함됩니다. 삭제할 사진을 선택해 주세요.</p>
  <p class="hint" data-draft-hint hidden>임시 저장된 글의 첨부 사진에는 「임시 저장」 표시가 붙습니다. (브라우저 저장)</p>
  ${!bundles.length ? `<p class="notice">정리할 사진이 없습니다.</p><p><a class="btn" href="/settings#manage">돌아가기</a></p>`
    : !shown.length ? `<p class="notice">더 이상 정리할 사진이 없습니다.</p><p class="actions"><a class="btn" href="/settings/images">처음으로</a><a class="btn" href="/settings#manage">돌아가기</a></p>` : `
  <p><b>사진 ${bundles.length}장</b> · ${fmtSize(total)} <span class="hint">(목록 썸네일 포함)</span>${bundles.length > per ? ` <span class="hint">· ${from + 1}~${from + shown.length}번째</span>` : ''}</p>
  <form method="post" action="/settings/images/delete" autocomplete="off" data-img-clean>
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <input type="hidden" name="after" value="${h(after)}">
    <p><button type="button" class="btn" data-pick-all hidden>모두 고르기</button></p>
    <ul class="img-grid img-pick">${shown.map((b) => `<li><label><input type="checkbox" name="pick" value="${h(b.name)}"><img src="/uploads/${h(b.preview)}" alt="" loading="lazy"></label></li>`).join('')}</ul>
    ${nav}
    <div class="actions"><a class="btn" href="/settings#manage">돌아가기</a><button type="submit" class="btn danger" data-pick-submit>고른 사진 지우기</button></div>
  </form>`}
</div>`;
  return page(c, { title: '사진 정리', noIndex: true, editPage: true, mainClass: 'container' }, body);
}

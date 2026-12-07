// 사이트 설정 화면(디자인·프로필·카테고리·관리 탭)과 저장, 안 쓰는 사진 정리
import { ASSET_VER } from './config.js';
import { VERSION } from './version.js';
import {
  h, findCat, mbSubstr, randomHex, normColor, colorField, DEFAULT_ACCENT, upsertStmt, countsStaleStmt, TITLE_FONTS, HAND_FONTS, titleFontOf, subTabs, loadSite,
} from './lib.js';
import { titleFontClass } from './layout.js';
import { page, redirect, requireAdmin, requireCsrf, readForm } from './http.js';
import { pwError } from './auth.js';
import { countRows } from './counts.js';
import { findUnusedImages, deleteImages, CLEAN_MIN_AGE_DAYS } from './images.js';

const MAX_CATEGORIES = 30;

// ---------- 사이트 설정 ----------
/** 카테고리별 글 수 (비공개 포함). 저장할 때 글을 옮길지 정하는 데 쓰므로 세어 둔 값이 아니라 지금 DB 에서 직접 셈 */
async function postCounts(env) {
  const { results } = await env.DB.prepare('SELECT category, COUNT(*) AS n FROM posts GROUP BY category').all();
  return Object.fromEntries(results.map((r) => [r.category, r.n]));
}
/** 화면에 보여 줄 카테고리별 글 수 (비공개 포함): 세어 둔 값으로 (counts.js) */
async function shownCounts(c) {
  const out = {};
  for (const r of await countRows(c)) out[r.category] = (out[r.category] || 0) + r.n;
  return out;
}

// 설정 화면의 탭 (주소 #design 처럼 열 수 있음)
const SETTINGS_TABS = [['design', '디자인'], ['profile', '프로필'], ['category', '카테고리'], ['manage', '관리']];
// 설정 → 디자인 탭의 소분류
const DESIGN_SUBS = [['sitename', '사이트 이름'], ['corner', '모서리 장식'], ['favicon', '파비콘'], ['accent', '포인트 색상']];
// 설정 → 관리 탭의 소분류
const MANAGE_SUBS = [['images', '사진 정리'], ['security', '보안'], ['update', '업데이트']];

const CATS_STALE_MSG = '다른 창에서 카테고리가 바뀌었습니다. 아래는 지금의 카테고리 목록입니다. 카테고리를 다시 확인한 뒤 저장하세요. (다른 설정은 이 창에서 고친 그대로입니다)';
/** DB 에 저장된 카테고리 설정 전체(주소·이름·게임·소설 여부·순서)의 짧은 지문 (설정 화면을 연 뒤 다른 창에서 카테고리가 바뀌었는지 비교용) */
const catsBase = (raw) => {
  let x = 0x811c9dc5; // FNV-1a 32비트
  for (const ch of String(raw ?? '')) { x ^= ch.codePointAt(0); x = Math.imul(x, 0x01000193) >>> 0; }
  return x.toString(16).padStart(8, '0');
};

export async function settingsForm(c, form = null, errors = [], saved = false) {
  requireAdmin(c);
  const counts = await shownCounts(c);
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
        <input type="text" class="cat-name" value="${h(x.name)}" maxlength="30" required pattern=".*\\S.*" title="카테고리 이름을 입력하세요 (공백만은 안 됩니다)" aria-label="카테고리 이름">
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
    <!-- 카테고리 목록: 스크립트가 저장 직전에 화면의 목록으로 채움. 스크립트가 없으면 지금 목록 그대로 보냄(카테고리는 바뀌지 않음) -->
    <input type="hidden" name="categories_json" id="categories-json" value="${h(JSON.stringify(s.categories.map((x) => ({ key: x.key, name: x.name, game: !!x.game, novel: !!x.novel }))))}">
    <!-- 이 화면을 그릴 때 DB 에 있던 카테고리 목록 전체(주소·이름·게임·웹소설 표시)의 지문: 저장할 때 그 사이 다른 창에서 카테고리가 바뀌었는지 확인 (settingsSave 의 catsBase) -->
    <input type="hidden" name="cats_base" value="${h(catsBase(c.site.categoriesRaw))}">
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
      <p class="hint">프로필 페이지의 내용은 <a href="/about">프로필 페이지</a> 오른쪽 위의 <b>프로필 페이지 편집</b> 버튼으로 고칩니다.</p>
    </section>
    </div>

    <div class="tab-panel" id="panel-category" role="tabpanel" aria-labelledby="tab-category" data-panel="category">
    <section class="set-group">
      <h2 class="nojs-only">카테고리</h2>
      <label>전체 글 메뉴 이름
        <input type="text" name="all_label" value="${h(s.allLabel)}" maxlength="20" placeholder="전체">
      </label>
      <ul class="cat-list" id="cat-list" data-removed="${s.removed || 0}" data-move="${Number.isInteger(s.moveTo) ? s.moveTo : ''}">${rows}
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
    <p><a class="btn" href="/settings/update">업데이트 확인</a> <a class="btn" href="/settings/errors">서버 오류 기록</a></p>
  </section>
  </div>

  <div class="sub-panel" id="subpanel-security" role="tabpanel" aria-labelledby="sub-security" data-subpanel="security">
  <section class="set-group" id="security">
    <h2 class="nojs-only">보안</h2>
    ${c.url.searchParams.has('loggedout') ? '<p class="notice">다른 모든 기기에서 로그아웃했습니다. 이 기기는 로그인 상태가 유지됩니다.</p>' : ''}
    <p class="hint">지금 보고 있는 이 브라우저에서만 로그아웃하려면 <b>톱니바퀴</b>를 눌러 아래에 펼쳐지는 <b>문</b> 아이콘을 누르세요. 아래 버튼은 PC방·다른 사람 기기 등에서 로그인해 두고 잊었을 때 사용하세요.</p>
    <noscript><form method="post" action="/logout" class="logout-all"><input type="hidden" name="csrf" value="${h(c.csrf)}"><button type="submit" class="btn">이 브라우저에서만 로그아웃</button></form></noscript>
    <form method="post" action="/settings/logout-all" class="logout-all">
      <input type="hidden" name="csrf" value="${h(c.csrf)}">
      <button type="submit" class="btn" name="keep_this" value="1" data-confirm="이 기기를 뺀 다른 모든 기기에서 로그아웃할까요?">다른 모든 기기에서 로그아웃</button>
      <button type="submit" class="btn danger" name="keep_this" value="0" data-confirm="이 기기를 포함해 모든 기기에서 로그아웃할까요?">이 기기 포함 모두 로그아웃</button>
    </form>
    <p class="hint">· 다른 모든 기기: 이 기기만 남기고 전부 로그아웃<br>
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

export async function settingsSave(c) {
  requireAdmin(c);
  const f = await readForm(c);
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
  const shown = []; // 저장에 실패해 화면을 다시 그릴 때 쓸 목록: 주소를 바꾸려던 카테고리는 원래 주소 그대로
  //  (새 주소를 화면에 넣으면, 고쳐서 다시 저장할 때 원래 주소의 글을 "삭제된 카테고리"의 글로 보고 엉뚱한 카테고리로 옮겨 버림)
  if (input.length > MAX_CATEGORIES) errors.push(`카테고리는 ${MAX_CATEGORIES}개까지 만들 수 있습니다.`);
  const catAt = []; // 화면의 줄 번호 → 그 줄의 카테고리 ("옮길 곳"은 줄 번호로 오므로, 이름이 빈 줄을 건너뛰어도 번호가 밀리지 않게)
  const seenOld = new Set(); // 요청에 적힌 원래 주소 (같은 주소가 두 번 오면 두 번째는 새 카테고리)
  for (const x of input.slice(0, MAX_CATEGORIES)) {
    const name = mbSubstr(String(x && x.name || '').trim().replace(/\s+/g, ' '), 30);
    catAt.push(null);
    if (!name) continue;
    const oldKey = String(x.key || '');
    let key = oldKey;
    if (!CODE_KEY.test(key) || used.has(key)) {
      do { key = 'c' + randomHex(4); } while (used.has(key));
      // 예전 주소(영문 이름)인 카테고리는 새 주소로 바꾸고 글도 옮김. 같은 주소가 두 줄에 있으면(조작된 요청) 두 번째 줄은 새 카테고리로 봄
      // (그러지 않으면 첫 번째 줄 카테고리의 글이 전부 두 번째 줄로 옮겨짐)
      if (!seenOld.has(oldKey) && /^[a-z0-9_-]{1,40}$/i.test(oldKey) && findCat(c.site, oldKey)) renames[oldKey] = key;
    }
    seenOld.add(oldKey);
    used.add(key);
    // 소설 연재와 게임 정보는 함께 쓰지 않음 (소설 연재가 우선)
    cats.push({ key, name, game: !!x.game && !x.novel, novel: !!x.novel });
    shown.push({ ...cats[cats.length - 1], key: renames[oldKey] === key ? oldKey : key });
    catAt[catAt.length - 1] = cats[cats.length - 1];
  }
  if (!cats.length) errors.push('카테고리는 하나 이상 있어야 합니다.');

  const form = {
    title: str('site_title', 60), desc: str('site_desc', 160),
    allLabel: str('all_label', 20) || '전체', profileLabel: str('profile_label', 20) || '프로필',
    profileEnabled: !!f.get('profile_enabled'),
    categories: cats.length ? shown : c.site.categories,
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
  // 오래 열어 둔 설정 창: 그 사이 다른 창에서 카테고리를 만들거나 지웠으면 이 창의 목록은 옛것
  // → 그대로 저장하면 새로 만든 카테고리를 "지운 카테고리"로 보고 그 글을 옮겨 버림. 지금 목록으로 다시 그려 다시 고르게 함
  //  (카테고리 말고 다른 칸은 이 창에서 고친 값 그대로 남김)
  const catsStale = f.has('cats_base') && String(f.get('cats_base')) !== catsBase(c.site.categoriesRaw);
  if (catsStale) {
    errors.unshift(CATS_STALE_MSG);
    form.categories = c.site.categories;
  }
  if (errors.length) {
    // 다시 그린 화면에서도 "글이 있는 카테고리를 지움"과 고른 "옮길 곳"이 이어지게 (그러지 않으면 선택칸이 숨고 첫 카테고리로 옮겨짐)
    const counts = await postCounts(c.env);
    const shownKeys = new Set(form.categories.map((x) => x.key));
    form.removed = c.site.categories.filter((x) => !shownKeys.has(x.key)).reduce((a, x) => a + (counts[x.key] || 0), 0);
    const mv = parseInt(f.get('move_to'), 10);
    form.moveTo = Number.isInteger(mv) && !catsStale ? mv : null;
    return settingsForm(c, form, errors);
  }

  // 삭제된(또는 원래 어디에도 속하지 않은) 카테고리의 글 → 선택한 카테고리로 이동
  const counts = await postCounts(c.env);
  const keep = new Set(cats.map((x) => x.key));
  // 주소만 바뀐 카테고리의 글은 "삭제된 카테고리"로 보지 않음 (아래에서 새 코드로 옮김)
  const orphanKeys = Object.keys(counts).filter((k) => !keep.has(k) && !renames[k]);
  const moveIdx = parseInt(f.get('move_to'), 10);
  const target = (catAt[moveIdx] || cats[0]).key;

  const stmts = [
    // 맨 앞: 이 요청이 읽은 카테고리 설정이 지금도 그대로인지 확인. 그 사이(위 확인 ~ 여기) 다른 창이 저장했으면
    // 오류를 내 묶음 전체를 취소함 (json() 에 JSON 이 아닌 값을 주면 오류) → 아래 catch 에서 지금 목록으로 다시 그림
    c.env.DB.prepare("SELECT CASE WHEN (SELECT v FROM settings WHERE k = 'categories') IS ? THEN 1 ELSE json('stale categories') END").bind(c.site.categoriesRaw),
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
    // (submit_tok 지움: 예전 새 글 화면에서 다시 저장해도 옛 카테고리로 덮어쓰지 않고 새 글로)
    stmts.push(c.env.DB.prepare('UPDATE posts SET category = ?, submit_tok = NULL WHERE category = ?').bind(newKey, oldKey));
    stmts.push(c.env.DB.prepare('UPDATE series_info SET category = ? WHERE category = ?').bind(newKey, oldKey));
  }
  // D1 은 한 문장에 값을 100개까지만 받으므로 90개씩 나눔 (예전 카테고리 주소가 아주 많이 쌓인 경우 대비)
  for (let i = 0; i < orphanKeys.length; i += 90) {
    const part = orphanKeys.slice(i, i + 90);
    const inList = part.map(() => '?').join(', ');
    stmts.push(c.env.DB.prepare(`UPDATE posts SET category = ?, submit_tok = NULL WHERE category IN (${inList})`).bind(target, ...part));
    // 작품 정보(줄거리·표지)도 글과 함께 옮김. 옮길 카테고리에 같은 이름의 작품이 이미 있으면 그쪽 정보를 남김
    stmts.push(c.env.DB.prepare(`UPDATE OR IGNORE series_info SET category = ? WHERE category IN (${inList})`).bind(target, ...part));
  }
  // 어느 카테고리에도 속하지 않는 작품 정보 정리 (남아 있으면 표지 사진이 '사용 중'으로 잡혀 사진 정리에서 지워지지 않음)
  const keepKeys = cats.map((x) => x.key);
  stmts.push(c.env.DB.prepare(`DELETE FROM series_info WHERE category NOT IN (${keepKeys.map(() => '?').join(', ')})`).bind(...keepKeys));
  stmts.push(countsStaleStmt(c.env)); // 글이 다른 카테고리로 옮겨졌을 수 있으므로 메뉴의 글 수를 다시 셈
  try {
    await c.env.DB.batch(stmts);
  } catch (e) {
    if (!/malformed JSON/i.test(String(e && e.message))) throw e;
    const now = await loadSite(c.env); // (거의 동시에 다른 창이 저장한 카테고리로 다시 그림)
    c.site = now;
    form.categories = now.categories;
    form.moveTo = null;
    form.removed = 0;
    return settingsForm(c, form, [CATS_STALE_MSG]);
  }
  return redirect(`/settings?saved=1#${form.tab}`);
}

/** 안 쓰는 사진 정리: GET = 찾아서 보여주기, POST = 삭제 */
export async function cleanImages(c) {
  requireAdmin(c);
  const fmtSize = (n) => (n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB');
  if (c.request.method === 'POST') {
    const f = await readForm(c);
    await requireCsrf(c, f.get('csrf'));
    // 지우기 직전에 다시 계산 (그 사이 새 글에 쓰인 사진은 지우지 않도록)
    const unusedNow = await findUnusedImages(c.env);
    await deleteImages(c.env, unusedNow.map((x) => x.key));
    // 결과는 주소로 넘기고 화면은 다시 열어서 보여 줌 → 한 요청에서 사진 전체를 두 번 훑지 않음 (사진이 많으면 처리 시간 한도에 걸릴 수 있음)
    return redirect(`/settings/images?deleted=${unusedNow.length}&bytes=${unusedNow.reduce((a, x) => a + x.size, 0)}`);
  }
  const deleted = parseInt(c.url.searchParams.get('deleted'), 10);
  const done = deleted >= 0 ? `사진 ${deleted}개(${fmtSize(parseInt(c.url.searchParams.get('bytes'), 10) || 0)})를 지웠습니다.` : '';
  const unused = await findUnusedImages(c.env);
  const total = unused.reduce((a, x) => a + x.size, 0);
  const photos = unused.filter((x) => !/_[tm]\.\w+$/.test(x.key)); // 미리보기는 원본 사진만 (목록 썸네일 _t·휴대폰용 중간 크기 _m 은 같은 사진의 사본이라 뺌)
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

// 공통 레이아웃: 헤더(사이트 이름) + 왼쪽 세로 메뉴 + 본문 + 꼬리말
import { ASSET_VER } from './config.js';
import { h, mbSubstr, HAND_FONTS } from './lib.js';

// 아이콘 (선 그림 SVG). 톱니바퀴·달은 Feather Icons(MIT), 연필·문은 Lucide(ISC) 모양 — 라이선스는 THIRD-PARTY-NOTICES.md
const svg = (d, w = 20) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_SEARCH = svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>');
const ICON_PENCIL = svg('<path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/>');
const ICON_MOON = svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>');
const ICON_GEAR = svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>');
// 문(이 브라우저에서 로그아웃): 관리자 톱니바퀴를 누르면 아래로 펼쳐짐
const ICON_DOOR = svg('<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.56v16.16a1 1 0 0 1-1.24.97L5 20V5.56a2 2 0 0 1 1.52-1.94l4-1A2 2 0 0 1 13 4.56z"/>');
const ICON_MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>', 22);

// 사이트 이름 글꼴 클래스: tf-글꼴 (+ 나눔손글씨는 공통 크기용 tf-hand, 기본 프리텐다드는 없음) + 굵게면 tb
// + 물결 밑줄이면 tw (밑줄을 사이트 이름 글자색으로 그리면 twc-text 도). settings.js 의 미리보기도 같은 규칙
export function titleFontClass(f, bold, wave, waveColor) {
  const font = !f || f === 'pretendard' ? '' : ` tf-${f}${HAND_FONTS.includes(f) ? ' tf-hand' : ''}`;
  return font + (bold ? ' tb' : '') + (wave ? ` tw${waveColor === 'text' ? ' twc-text' : ''}` : '');
}

// 화면 맨 위 헤더: 높이 PC 180px · 휴대폰 110px 고정(style.css), 왼쪽 위 구석에 모서리 장식 그림을 원본 크기로.
// 라이트 모드 transparent.png / 다크 모드 dark.png 를 둘 다 넣고 CSS 가 지금 모드 쪽만 보여 줌 (둘 다 아주 작은 그림)
// 설정 → 디자인 → 모서리 장식에서 끄면(header_corner = '0') 그림을 아예 넣지 않음
function banner(site) {
  const corner = site.headerCorner
    ? `<img class="hd-corner hd-light" src="/assets/header/transparent.png?v=${ASSET_VER}" alt="" decoding="async"><img class="hd-corner hd-dark" src="/assets/header/dark.png?v=${ASSET_VER}" alt="" decoding="async">`
    : '';
  return `<div class="site-banner${site.titleAlign !== 'left' ? ` ta-${site.titleAlign}` : ''}${titleFontClass(site.titleFont, site.titleBold, site.titleWave, site.titleWaveColor)}">
  <a href="/" aria-label="${h(site.title)} 첫 페이지">${corner}<span class="site-title"><span><em>${h(site.title)}</em></span></span></a>
</div>`;
}

/**
 * @param {object} c    요청 컨텍스트 { url, site, session, csrf, side }
 * @param {object} o    { title, desc, noIndex, bodyClass, mainClass, activeCat, activeProfile, extraStyles, extraScripts, serifFont }
 * @param {string} body <main> 안의 HTML
 */
export function layout(c, o, body) {
  const site = c.site;
  // 브라우저 탭 제목: "사이트명 - 카테고리·글 제목" (첫 페이지는 사이트명만)
  const fullTitle = o.title ? `${site.title} - ${o.title}` : site.title;
  const activeCat = o.activeCat ?? null;
  const admin = c.session.admin;
  const q = c.url.searchParams.get('q') || '';
  const year = new Date(Date.now() + 9 * 3600e3).getUTCFullYear();
  // 링크 미리보기(카카오톡·SNS)용: 절대 주소 필요
  const origin = c.url.origin;
  // 대표 사진이 없으면 og:image 를 아예 넣지 않음 (기본 그림 없음 → 미리보기는 제목·설명만)
  const ogImage = o.ogImage ? (o.ogImage.startsWith('http') ? o.ogImage : origin + o.ogImage) : '';
  // 글쓰기: 보고 있는 카테고리(목록 또는 글의 카테고리)가 미리 선택되게
  const writeCat = o.writeCat || activeCat || '';
  const writeHref = writeCat ? `/write?cat=${h(encodeURIComponent(writeCat))}` : '/write';
  // 로그인 후 지금 보던 페이지로 돌아오도록 현재 주소를 함께 넘김
  const here = c.url.pathname + c.url.search;
  const loginNext = /^\/(login|install|logout)/.test(c.url.pathname) ? '' : `?next=${h(encodeURIComponent(here))}`;

  // 카테고리 메뉴 + 글 수 (c.side 가 없으면 숫자 없이)
  const counts = c.side ? c.side.counts : null;
  const num = (k) => (counts && counts[k] != null ? `<span class="gnb-n">${counts[k]}</span>` : '');
  const gnb = [`<a href="/list" class="${activeCat === '' ? 'on' : ''}">${h(site.allLabel)}${num('')}</a>`]
    .concat(site.categories.map((cat) =>
      `<a href="/?cat=${encodeURIComponent(cat.key)}" class="${activeCat === cat.key ? 'on' : ''}">${h(cat.name)}${num(cat.key)}</a>`))
    .join('\n        ');

  // 프로필 메뉴: 켜져 있고 내용이 있을 때 표시 (관리자에게는 내용이 없어도 표시해서 작성할 수 있게)
  const showProfile = site.profileEnabled && (site.profileHasContent || admin);
  const profileLink = showProfile
    ? `<a class="profile-link${o.activeProfile ? ' on' : ''}" href="/about">${h(site.profileLabel)}</a>`
    : '';
  // 프로필 버튼 위 프로필 사진 (프로필 편집에서 올린 사진). 보여 주기만 하고 링크는 없음 — 프로필 페이지는 바로 아래 프로필 버튼으로 들어감.
  // 테두리는 프로필 페이지와 같은 '사진 테두리' 색
  const profilePhoto = showProfile && site.adminPhoto
    ? `<span class="side-photo" style="--pf-soft:${site.adminPhotoRing}"><img src="${h(site.adminPhoto)}" alt="" width="100" height="100" decoding="async"></span>`
    : '';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(fullTitle)}</title>
<meta name="description" content="${h(o.desc ?? site.desc)}">
${o.noIndex ? '<meta name="robots" content="noindex">' : ''}
<meta property="og:type" content="${o.ogType || 'website'}">
<meta property="og:site_name" content="${h(site.title)}">
<meta property="og:title" content="${h(o.title || site.title)}">
<meta property="og:description" content="${h(mbSubstr((o.desc ?? site.desc) || site.title, 120))}">
<meta property="og:url" content="${h(origin + c.url.pathname + c.url.search)}">
${ogImage ? `<meta property="og:image" content="${h(ogImage)}">
` : ''}<meta property="og:locale" content="ko_KR">
<meta name="twitter:card" content="${o.ogImage ? 'summary_large_image' : 'summary'}">
${site.favicon
  // 설정 → 디자인에서 올린 파비콘 (192×192 PNG). 휴대폰 홈 화면 아이콘도 이것으로
  ? `<link rel="icon" href="${h(site.favicon)}" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="${h(site.favicon)}" sizes="192x192">`
  // 기본 파비콘은 두지 않음: 올리기 전에는 빈 아이콘 (브라우저가 없는 /favicon.ico 를 매번 찾지 않도록 빈 값으로 지정)
  : '<link rel="icon" href="data:,">'}
<meta name="theme-color" content="#ffffff">
<!-- Pretendard: 외부(jsDelivr)에서 불러오므로 파일 지문(integrity)을 붙여, 파일 내용이 바뀌면 브라우저가 쓰지 않게 함.
     .min.css 는 jsDelivr 가 그때그때 압축해 만드는 파일이라 지문이 바뀔 수 있어, 바뀌지 않는 원본 .css 를 씀 -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css" integrity="sha384-2nNKoOPayicGa+aRguOQuiZP+RqQ4G3jalfDeOgftkKD7zBM2gJXTwcFqCZltdv0" crossorigin="anonymous">
${o.serifFont
  // 명조(Noto Serif KR)는 글쓰기 편집기에서 그 글꼴을 고른 글을 볼 때만 구글 글꼴에서 불러옴
  // (그 밖의 화면에서는 방문자 접속 정보가 구글로 가지 않고, 화면도 그만큼 빨리 뜸)
  ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;700&display=swap">
` : ''}<link rel="preload" href="/assets/fonts/MaruBuri-Regular.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/fonts/maruburi.css?v=${ASSET_VER}">
${HAND_FONTS.includes(site.titleFont) ? `<link rel="stylesheet" href="/assets/fonts/nanum/${site.titleFont}.css?v=${ASSET_VER}">
` : ''}<link rel="stylesheet" href="/assets/entry.css?v=${ASSET_VER}">
<link rel="stylesheet" href="/assets/style.css?v=${ASSET_VER}">
${o.extraStyles || ''}
${site.accentColor ? `<style>/* 설정에서 고른 포인트 색 (다크 모드는 같은 색을 밝게) */
:root{--accent:${site.accentColor}}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){--accent:color-mix(in srgb,${site.accentColor} 60%,#fff)}}
:root[data-theme="dark"]{--accent:color-mix(in srgb,${site.accentColor} 60%,#fff)}</style>` : ''}
<script nonce="${h(c.nonce || '')}">(function(){var d=document.documentElement;d.classList.add('js');try{var t=localStorage.getItem('theme');if(!t){var m=/(?:^|;\\s*)site_keep=([^;]*)/.exec(document.cookie);if(m)t=(JSON.parse(decodeURIComponent(m[1]))||{}).theme;}if(t==='dark'||t==='light')d.setAttribute('data-theme',t);}catch(e){}})();</script>
</head>
<body class="${h(o.bodyClass || '')}">
${banner(site)}
<!-- 헤더 아래 전체 틀 (PC: 메뉴 | 본문). body 대신 이 상자에 격자를 써서, 편집기 등이 body 에 덧붙이는 요소가 배치를 흐트러뜨리지 않게 -->
<div class="page">
<!-- 왼쪽 세로 메뉴. 1200px 미만에서는 맨 위 한 줄(☰ · 검색 · 아이콘) + ☰ 를 누르면 열리는 서랍 -->
<aside class="side">
  <button type="button" class="icon-btn side-burger" id="side-toggle" aria-label="메뉴 열기" aria-expanded="false" aria-controls="side-drawer">${ICON_MENU}</button>
  <div class="side-drawer" id="side-drawer">
    ${profilePhoto}
    ${profileLink}
    <nav class="gnb" aria-label="카테고리">
        ${gnb}
    </nav>
  </div>
  <div class="tools">
    <button type="button" class="icon-btn" id="search-toggle" aria-label="검색" aria-expanded="false">${ICON_SEARCH}</button>
    ${admin ? `<a class="icon-btn" href="${writeHref}" aria-label="글쓰기" title="글쓰기">${ICON_PENCIL}</a>` : ''}
    <button type="button" class="icon-btn" id="theme-toggle" aria-label="다크 모드 전환">${ICON_MOON}</button>
    ${admin ? `<div class="admin-menu" id="admin-menu">
      <a class="icon-btn" id="admin-gear" href="/settings" aria-label="설정" title="설정" aria-expanded="false" aria-controls="admin-drop">${ICON_GEAR}</a>
      <form class="admin-drop" id="admin-drop" method="post" action="/logout" hidden>
        <input type="hidden" name="csrf" value="${h(c.csrf)}">
        <button type="submit" class="icon-btn" aria-label="이 브라우저에서 로그아웃" title="이 브라우저에서 로그아웃">${ICON_DOOR}</button>
      </form>
    </div>`
            : `<a class="icon-btn" href="/login${loginNext}" aria-label="관리자 로그인" title="관리자">${ICON_GEAR}</a>`}
  </div>
  <!-- 검색창: 스크립트가 있으면 돋보기를 눌러 열고(closed 를 뗌), 스크립트가 없으면 늘 보임 (style.css 의 .js 규칙) -->
  <form class="search-bar${q ? '' : ' closed'}" action="/list" method="get">
    <input type="search" name="q" value="${h(q)}" maxlength="100" aria-label="검색어">
  </form>
  <div class="side-dim" hidden></div>
</aside>
<main class="${h(o.mainClass || 'container')}">
${body}
</main>
<footer class="site-footer">
  <div class="footer-inner">
    <span>© ${year} ${h(site.title)}</span>
  </div>
</footer>
</div>
${c.notify || c.updateNotify || c.errorNotify ? `<div class="notify-stack">${c.errorNotify || ''}${c.updateNotify || ''}${c.notify || ''}</div>\n<script src="/assets/notify.js?v=${ASSET_VER}"></script>` : ''}
<script src="/assets/site.js?v=${ASSET_VER}"></script>
${o.extraScripts || ''}
</body>
</html>`;
}

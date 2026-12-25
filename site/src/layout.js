// 공통 레이아웃: 헤더(사이트 이름) + 왼쪽 세로 메뉴 + 본문 + 꼬리말
import { ASSET_VER } from './config.js';
import { h, mbSubstr, HAND_FONTS, HEADER_H, BTN_INK } from './lib.js';

// 아이콘: Feather Icons(MIT)·Lucide(ISC) 모양, 라이선스는 THIRD-PARTY-NOTICES.md
const svg = (d, w = 20) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON_SEARCH = svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>');
const ICON_PENCIL = svg('<path d="M17 3a2.8 2.8 0 0 1 4 4L7.5 20.5 2 22l1.5-5.5z"/><path d="m15 5 4 4"/>');
const ICON_MOON = svg('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>');
const ICON_GEAR = svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>');
const ICON_DOOR = svg('<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.56v16.16a1 1 0 0 1-1.24.97L5 20V5.56a2 2 0 0 1 1.52-1.94l4-1A2 2 0 0 1 13 4.56z"/>');
const ICON_MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>', 22);

// 사이트 이름 글꼴 클래스 (settings.js 의 미리보기도 같은 규칙)
export function titleFontClass(f, bold, wave, waveColor) {
  const font = !f || f === 'pretendard' ? '' : ` tf-${f}${HAND_FONTS.includes(f) ? ' tf-hand' : ''}`;
  return font + (bold ? ' tb' : '') + (wave ? ` tw${waveColor === 'text' ? ' twc-text' : ''}` : '');
}

// 설정에서 고른 포인트 색(다크 모드는 같은 색을 밝게)과 버튼 글자색. 둘 다 기본값이면 아무것도 넣지 않음
function accentStyle(site) {
  const ink = site.btnInkLight !== 'light' || site.btnInkDark !== 'dark';
  if (!site.accentColor && !ink) return '';
  const vars = (accent, k) => (site.accentColor ? `--accent:${accent};` : '') + (ink ? `--btn-ink:${BTN_INK[k]};` : '');
  const dark = vars(`color-mix(in srgb,${site.accentColor} 60%,#fff)`, site.btnInkDark);
  return `<style>/* 설정에서 고른 포인트 색·버튼 글자색 */
:root{${vars(site.accentColor, site.btnInkLight)}}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${dark}}}
:root[data-theme="dark"]{${dark}}</style>`;
}

// mode: '' 라이트·다크 공통 / 'light'·'dark' 그 모드에서만 보임 (숨긴 쪽 그림은 loading="lazy" 로 내려받지 않게)
function bannerBox(site, img, mode) {
  const lazy = mode ? ' loading="lazy"' : '';
  const corner = (m, file) => (mode && mode !== m ? ''
    : `<img class="hd-corner hd-${m}" src="/assets/header/${file}.png?v=${ASSET_VER}" alt="" decoding="async"${lazy}>`);
  const pic = img ? `<img class="hd-img" src="${h(img)}" alt="" decoding="async"${lazy || ' fetchpriority="high"'}>`
    : site.headerCorner ? corner('light', 'transparent') + corner('dark', 'dark') : '';
  // 기본 높이는 style.css 에 있음
  const hv = (name, v, def) => { const x = v || (img ? 'auto' : def); return x === def ? '' : `--${name}:${x === 'auto' ? x : x + 'px'};`; };
  const css = hv('hd-hp', site.headerHPc, HEADER_H.pc) + hv('hd-hm', site.headerHM, HEADER_H.m);
  return `<div class="site-banner${mode ? ` bn-${mode}` : ''}${img ? ` ${site.headerFit === 'orig' ? 'fit-orig' : `fit-cover pos-${site.headerPos}`}` : ''}${site.titleAlign !== 'left' ? ` ta-${site.titleAlign}` : ''}${titleFontClass(site.titleFont, site.titleBold, site.titleWave, site.titleWaveColor)}"${css ? ` style="${css}"` : ''}>
  <a href="/" aria-label="${h(site.title)} 첫 페이지">${pic}<span class="site-title"><span><em>${h(site.title)}</em></span></span></a>
</div>`;
}

// 그림이 있는 모드는 그림, 없는 모드는 모서리 장식
function banner(site) {
  const dark = site.headerDarkOn ? site.headerImageDark : site.headerImage;
  if (dark === site.headerImage) return bannerBox(site, dark, '');
  return bannerBox(site, site.headerImage, 'light') + '\n' + bannerBox(site, dark, 'dark');
}

export function layout(c, o, body) {
  const site = c.site;
  const fullTitle = o.title ? `${site.title} - ${o.title}` : site.title;
  const activeCat = o.activeCat ?? null;
  const admin = c.session.admin;
  const q = c.url.searchParams.get('q') || '';
  const year = new Date(Date.now() + 9 * 3600e3).getUTCFullYear();
  const origin = c.url.origin;
  const ogImage = o.ogImage ? (o.ogImage.startsWith('http') ? o.ogImage : origin + o.ogImage) : '';
  const writeCat = o.writeCat || activeCat || '';
  const writeHref = writeCat ? `/write?cat=${h(encodeURIComponent(writeCat))}` : '/write';
  const here = c.url.pathname + c.url.search;
  const loginNext = /^\/(login|install|logout)/.test(c.url.pathname) ? '' : `?next=${h(encodeURIComponent(here))}`;

  const counts = c.side ? c.side.counts : null;
  const num = (k) => (counts && counts[k] != null ? `<span class="gnb-n">${counts[k]}</span>` : '');
  const gnb = [`<a href="/list" class="${activeCat === '' ? 'on' : ''}">${h(site.allLabel)}${num('')}</a>`]
    .concat(site.categories.map((cat) =>
      `<a href="/?cat=${encodeURIComponent(cat.key)}" class="${activeCat === cat.key ? 'on' : ''}">${h(cat.name)}${num(cat.key)}</a>`))
    .join('\n        ');

  const showProfile = site.profileEnabled && (site.profileHasContent || admin);
  const profileLink = showProfile
    ? `<a class="profile-link${o.activeProfile ? ' on' : ''}" href="/about">${h(site.profileLabel)}</a>`
    : '';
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
  ? `<link rel="icon" href="${h(site.favicon)}" type="image/png" sizes="192x192">
<link rel="apple-touch-icon" href="${h(site.favicon)}" sizes="192x192">`
  // 빈 아이콘: 브라우저가 없는 /favicon.ico 를 매번 찾지 않게
  : '<link rel="icon" href="data:,">'}
<meta name="theme-color" content="#ffffff">
<!-- Pretendard: 외부(jsDelivr)에서 불러오므로 파일 지문(integrity)을 붙여, 파일 내용이 바뀌면 브라우저가 쓰지 않게 함.
     .min.css 는 jsDelivr 가 그때그때 압축해 만드는 파일이라 지문이 바뀔 수 있어, 바뀌지 않는 원본 .css 를 씀 -->
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css" integrity="sha384-2nNKoOPayicGa+aRguOQuiZP+RqQ4G3jalfDeOgftkKD7zBM2gJXTwcFqCZltdv0" crossorigin="anonymous">
${o.serifFont
  // 명조는 그 글꼴을 쓴 글에서만 불러옴 (그 밖에는 방문자 접속 정보가 구글로 가지 않게)
  ? `<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Serif+KR:wght@400;700&display=swap">
` : ''}<link rel="preload" href="/assets/fonts/MaruBuri-Regular.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/fonts/maruburi.css?v=${ASSET_VER}">
${HAND_FONTS.includes(site.titleFont) ? `<link rel="stylesheet" href="/assets/fonts/nanum/${site.titleFont}.css?v=${ASSET_VER}">
` : ''}<link rel="stylesheet" href="/assets/entry.css?v=${ASSET_VER}">
<link rel="stylesheet" href="/assets/style.css?v=${ASSET_VER}">
${o.extraStyles || ''}
${accentStyle(site)}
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
        <button type="submit" class="icon-btn" aria-label="로그아웃" title="로그아웃">${ICON_DOOR}</button>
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
${!o.editPage && (c.notify || c.updateNotify || c.errorNotify) ? `<div class="notify-stack">${c.errorNotify || ''}${c.updateNotify || ''}${c.notify || ''}</div>\n<script src="/assets/notify.js?v=${ASSET_VER}"></script>` : ''}
<script src="/assets/site.js?v=${ASSET_VER}"></script>
${!admin && site.newPostNotify && !o.noNewPosts ? `<script src="/assets/newposts.js?v=${ASSET_VER}" defer></script>
` : ''}${o.extraScripts || ''}
</body>
</html>`;
}

import { ASSET_VER } from './config.js';
import { h, findCat, categoryName, stars, mbSubstr, excerpt, plainText, firstImageSrc, renderContent, fmtDate, isoKst } from './lib.js';
import { getCookie, tooOften } from './security.js';
import { HttpError, htmlResponse, isSecure, page, notFound } from './http.js';
import { countRows } from './counts.js';
import { layout } from './layout.js';
import { isNovelCat, novelCategoryPage, seriesPage, episodeParts } from './novel.js';
import { renderComments } from './comments.js';
import { usesSerif } from './editor-form.js';

// ---------- 글 수 ----------
// 카테고리·공개 여부별 글 수는 세어 둔 값을 씀 (counts.js 의 countRows)

/** 목록에 보이는 글 수 (목록 쿼리와 같은 기준). cat: 카테고리 키, 없으면 "전체"(소설 연재 카테고리 제외) */
const novelKeysOf = (c) => c.site.categories.filter((x) => x.novel).map((x) => x.key);

async function listTotal(c, cat) {
  const novelKeys = novelKeysOf(c);
  return (await countRows(c))
    .filter((r) => (c.session.admin || !r.is_private) && (cat ? r.category === cat : !novelKeys.includes(r.category)))
    .reduce((a, r) => a + r.n, 0);
}

// ---------- 왼쪽 메뉴: 카테고리별 글 수 ----------
/**
 * { counts: {[카테고리 키 | '']: 글 수} } — '' = "전체" 수 (목록과 같은 기준: 소설 카테고리 제외).
 * 소설 카테고리는 회차 수. 방문자에게는 비공개 글을 세지 않음 (목록에 보이는 수와 같게). 쿼리 하나로 끝냄
 */
export async function sideCounts(c) {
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

// ---------- 글 목록 ----------
// /list = 전체 글 목록 (+ ?cat= · ?q= · ?game= · ?series= · ?page=)
export const LIST_PARAMS = ['cat', 'q', 'game', 'series', 'page'];

// 글 보기·수정에서 읽는 칸 (검색용 본문 body_text 는 커서 빼고 읽음)
export const POST_COLS = 'id, category, title, content, excerpt, thumb, game_title, platform, playtime, rating, is_private, no_copy, views, created_at, updated_at, series, episode, char_count';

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

// 방문자 검색 횟수 제한: 검색과 아주 깊은 쪽은 글을 많이 훑어 D1 읽기 사용량이 많으므로, 같은 곳(IP)에서 1분에 30번까지 (security.js 의 tooOften)
const SEARCH_LIMIT = 30;

const DEEP_ROWS = 300; // 목록에서 앞의 글을 이만큼 이상 건너뛰는 쪽(깊은 쪽)도 검색처럼 횟수를 셈

const searchTooOften = (request) => tooOften('search', request, SEARCH_LIMIT);

export async function listPage(c) {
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
    const novelKeys = novelKeysOf(c);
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
export async function postPage(c) {
  const id = parseInt(c.url.searchParams.get('id'), 10) || 0;
  const post = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
  if (!post || (post.is_private && !c.session.admin)) return notFound(c);

  // 이전/다음 글: "전체" 목록에서 들어왔으면(list=all) 모든 글 사이에서,
  // 그 밖에는(카테고리 목록·검색·직접 링크) 같은 카테고리 글끼리만 이동
  const fromAll = c.url.searchParams.get('list') === 'all';
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  // "전체" 기준 이동에서도 소설 연재 글은 건너뜀
  const novelKeys = novelKeysOf(c);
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

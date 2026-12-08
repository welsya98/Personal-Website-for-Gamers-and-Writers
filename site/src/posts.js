// 글 목록·글 보기
import { ASSET_VER } from './config.js';
import {
  h, findCat, categoryName, stars, mbSubstr, excerpt, plainText, firstImageSrc, renderContent, fmtDate, isoKst,
} from './lib.js';
import { getCookie, tooOften } from './security.js';
import { HttpError, htmlResponse, isSecure, page, notFound } from './http.js';
import { countRows } from './counts.js';
import { layout } from './layout.js';
import { isNovelCat, novelCategoryPage, seriesPage, episodeParts } from './novel.js';
import { renderComments } from './comments.js';
import { usesSerif } from './editor-form.js';

const novelKeysOf = (c) => c.site.categories.filter((x) => x.novel).map((x) => x.key);

async function listTotal(c, cat) {
  const novelKeys = novelKeysOf(c);
  return (await countRows(c))
    .filter((r) => (c.session.admin || !r.is_private)
      && (cat ? r.category === cat : !novelKeys.includes(r.category)))
    .reduce((a, r) => a + r.n, 0);
}

export async function sideCounts(c) {
  const results = await countRows(c);
  const shown = {};
  for (const r of results)
    if (c.session.admin || !r.is_private) shown[r.category] = (shown[r.category] || 0) + r.n;
  const counts = { '': 0 };
  for (const cat of c.site.categories) {
    counts[cat.key] = shown[cat.key] || 0;
    if (!cat.novel) counts[''] += counts[cat.key];
  }
  return { counts };
}

// ---------- 글 목록 ----------
export const LIST_PARAMS = ['cat', 'q', 'game', 'series', 'page'];

export const POST_COLS = 'id, category, title, content, excerpt, thumb, game_title, platform, playtime, rating, is_private, no_copy, views, created_at, updated_at, series, episode, char_count';

// ---------- 검색용 본문 (posts.body_text) ----------
// 예전 글의 검색용 본문을 검색할 때마다 조금씩 채움 (CPU 한도 10ms 안에 들게 짧은 글만 3개씩)
let bodyTextFilled = false;

async function fillBodyText(env, n = 3) {
  if (bodyTextFilled) return;
  const { results } = await env.DB.prepare('SELECT id, content FROM posts WHERE body_text IS NULL AND length(content) <= 50000 LIMIT ?')
    .bind(n).all();
  if (results.length) {
    // AND body_text IS NULL: 그사이 저장된 새 값을 덮어쓰지 않게
    await env.DB.batch(results.map((r) => env.DB.prepare('UPDATE posts SET body_text = ? WHERE id = ? AND body_text IS NULL')
      .bind(plainText(r.content), r.id)));
  }
  if (results.length < n) bodyTextFilled = true;
}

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

// 검색·깊은 쪽은 D1 읽기를 많이 써서 방문자는 IP당 1분에 30번까지
const SEARCH_LIMIT = 30;

const DEEP_ROWS = 300;

const searchTooOften = (request) => tooOften('search', request, SEARCH_LIMIT);

export async function listPage(c) {
  const p = c.url.searchParams;
  let cat = p.get('cat') || '';
  if (!findCat(c.site, cat)) cat = '';
  const q = mbSubstr((p.get('q') || '').trim(), 100);
  const game = (p.get('game') || '').trim();
  // 쪽 번호 상한: 너무 큰 수는 DB 오류
  let pageNo = Math.min(100000, Math.max(1, parseInt(p.get('page'), 10) || 1));
  if (!c.session.admin && (q || (pageNo - 1) * c.cfg.postsPerPage >= DEEP_ROWS) && searchTooOften(c.request)) {
    throw new HttpError(429, q
      ? '검색을 너무 자주 했습니다. 1분쯤 뒤에 다시 시도하세요.'
      : '목록을 너무 빨리 넘겼습니다. 1분쯤 뒤에 다시 시도하세요.');
  }
  if (cat && !q && !game && isNovelCat(c.site, cat)) {
    const series = (p.get('series') || '').trim();
    return series ? seriesPage(c, cat, series) : novelCategoryPage(c, cat);
  }
  const fromAllList = !cat && !q && !game;

  const where = [];
  const params = [];
  if (!c.session.admin) where.push('is_private = 0');
  if (!cat && !q) {
    const novelKeys = novelKeysOf(c);
    if (novelKeys.length) {
      where.push(`category NOT IN (${novelKeys.map(() => '?').join(', ')})`); params.push(...novelKeys);
    }
  }
  if (cat)  { where.push('category = ?');   params.push(cat); }
  if (game) { where.push('game_title = ?'); params.push(game); }
  if (q) {
    await fillBodyText(c.env);
    // LIKE 대신 instr: D1 은 LIKE 패턴을 50바이트까지만 받음
    where.push('(instr(lower(title), lower(?)) > 0 OR instr(lower(body_text), lower(?)) > 0 OR (body_text IS NULL AND instr(lower(content), lower(?)) > 0))');
    params.push(q, q, q);
  }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const per = c.cfg.postsPerPage;
  const snipCols = q ? `, CASE WHEN instr(lower(body_text), lower(?)) > 0
         THEN substr(body_text, max(1, instr(lower(body_text), lower(?)) - 15), 150) END AS snip,
       max(1, instr(lower(body_text), lower(?)) - 15) AS snip_from, length(body_text) AS body_len` : '';
  // 글 수(total_n)를 같은 쿼리에서 셈 → D1 읽기 절반
  const countCol = q || game ? ', COUNT(*) OVER () AS total_n' : '';
  const pageRows = async (pg) => (await c.env.DB.prepare(`SELECT id, category, title, excerpt, thumb, game_title, platform, is_private, no_copy, created_at, views, series,
       (SELECT COUNT(*) FROM comments cm WHERE cm.post_id = posts.id AND cm.is_deleted = 0) AS cmt_count${snipCols}${countCol}
     FROM posts ${w} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...(q ? [q, q, q] : []), ...params, per, (pg - 1) * per).all()).results;
  let total;
  let posts;
  if (q || game) {
    posts = await pageRows(pageNo);
    if (posts.length) total = posts[0].total_n;
    else {
      total = pageNo > 1
        ? (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM posts ${w}`).bind(...params).first()).n : 0;
      const last = Math.max(1, Math.ceil(total / per));
      if (total && pageNo > last) { pageNo = last; posts = await pageRows(pageNo); }
    }
  } else {
    total = await listTotal(c, cat);
    pageNo = Math.min(pageNo, Math.max(1, Math.ceil(total / per)));
    posts = await pageRows(pageNo);
  }
  const pages = Math.max(1, Math.ceil(total / per));
  const previewOf = (r) => {
    // 우클릭 금지 글은 방문자에게 본문 일부도 보이지 않음
    if (r.no_copy && !c.session.admin) return '';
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
  else heading = c.site.allLabel;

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

  let activeCat = q ? null : cat;
  if (game && !q && !cat) {
    activeCat = null;
    if (total) {
      const { results: cats } = await c.env.DB.prepare(`SELECT DISTINCT category FROM posts ${w} LIMIT 2`)
        .bind(...params).all();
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

  const fromAll = c.url.searchParams.get('list') === 'all';
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  const novelKeys = novelKeysOf(c);
  const scope = fromAll
    ? (novelKeys.length ? `AND category NOT IN (${novelKeys.map(() => '?').join(', ')})` : '')
    : 'AND category = ?';
  const scopeArgs = fromAll ? novelKeys : [post.category];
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
  // 관리자·로봇·HEAD 요청은 세지 않고, 같은 브라우저는 24시간에 한 번
  let views = parseInt(post.views, 10) || 0;
  let seenCookie = null;
  const nowMin = Math.floor(Date.now() / 60000);
  const seen = (getCookie(c.request, 'site_seen') || '').split('.')
    .map((x) => /^(\d+)-([0-9a-z]{1,8})$/.exec(x)).filter(Boolean)
    .map((m) => [m[1], parseInt(m[2], 36)]).filter(([, t]) => nowMin - t < 24 * 60);
  const ua = c.request.headers.get('User-Agent') || '';
  // IP당 1분에 30번까지만 셈 (조회수 부풀리기·D1 쓰기 한도 소모 방지)
  if (c.request.method === 'GET' && !c.session.admin && !NOT_A_VISITOR.test(ua) && ua.length >= 10
    && !seen.some(([id]) => id === String(post.id))
    && !tooOften('view', c.request, 30)) {
    await countView(c.env, post.id);
    views += 1;
    seen.push([String(post.id), nowMin]);
    seenCookie = `site_seen=${seen.slice(-50).map(([id, t]) => `${id}-${t.toString(36)}`).join('.')}; Path=/; Max-Age=86400; HttpOnly; SameSite=Lax${isSecure(c.request) ? '; Secure' : ''}`;
  }

  const isGame = post.game_title || post.platform || post.playtime || post.rating;
  const catUrl = '/?cat=' + encodeURIComponent(post.category);
  const catName = categoryName(c.site, post.category);

  const adminLinks = c.session.admin ? `
        <span class="admin-links">
          <a href="/write?id=${post.id}">수정</a>
          <form method="post" action="/delete" data-confirm="이 글을 삭제할까요? 되돌릴 수 없습니다.">
            <input type="hidden" name="csrf" value="${h(c.csrf)}">
            <input type="hidden" name="id" value="${post.id}">
            <button type="submit" class="link-btn">삭제</button>
          </form>
        </span>` : '';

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
      title: (post.series ? `${post.series} - ` : '') + post.title, desc: post.no_copy ? undefined : post.excerpt,
      noIndex: !!post.is_private, writeCat: post.category, activeCat: fromAll ? '' : post.category,
      bodyClass: 'novel', ogType: 'article', ogImage: ogImageFor(post),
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
    activeCat: fromAll ? '' : post.category,
    ogType: 'article', ogImage: ogImageFor(post), serifFont: usesSerif(post.content),
    extraScripts: `<script src="/assets/comments.js?v=${ASSET_VER}"></script>`,
  }, body), 200, seenCookie ? { 'Set-Cookie': seenCookie } : {});
}

// 링크 미리보기 사진: 카카오톡 등이 WebP 를 못 읽어 JPEG·PNG·GIF 만. 비공개 글은 없음
function ogImageFor(post) {
  if (post.is_private) return null;
  const okType = (s) => s && /\.(jpe?g|png|gif)(\?|$)/i.test(s) && /^(https?:\/\/|\/uploads\/)/.test(s);
  if (okType(post.thumb)) return post.thumb;
  const first = firstImageSrc(post.content);
  if (okType(first)) return first;
  return null;
}

const NOT_A_VISITOR = new RegExp([
  'bot', 'crawl', 'spider', 'slurp', 'preview', 'facebookexternalhit', 'scrap', 'fetch', 'monitor', 'check',
  'curl', 'wget', 'python', 'httpie', 'httpclient', 'okhttp', 'java/', 'go-http', 'libwww', 'perl', 'ruby', 'php/',
  'axios', 'node', 'undici', 'postman', 'insomnia', 'powershell', 'headless', 'phantomjs', 'lighthouse', 'pagespeed',
].join('|'), 'i');

async function countView(env, id) {
  await env.DB.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').bind(id).run();
}

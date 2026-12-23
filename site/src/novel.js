// 소설 연재 카테고리: 작품 목록 → 작품 목차 → 회차 읽기 화면
import { ASSET_VER } from './config.js';
import { h, stripTags, textToHtml, UPLOAD_IMG_RE, mbSubstr, fmtDate, decodeEntities, findCat, categoryName } from './lib.js';
import { HttpError, page, redirect, requireAdmin, requireCsrf, readForm } from './http.js';

const STATUSES = ['연재중', '완결', '휴재'];

export function isNovelCat(site, key) {
  return !!(findCat(site, key) || {}).novel;
}

// 공백 포함 글자 수 (줄바꿈은 세지 않음)
export function countChars(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = stripTags(s);
  s = decodeEntities(s).replace(/ /g, ' ').replace(/[\r\n\t]/g, '');
  return Array.from(s).length;
}

// 회차가 없는 작품의 정보를 지움 (남으면 표지 사진이 계속 공개·사용 중으로 잡힘)
export function seriesInfoCleanupStmt(env) {
  return env.DB.prepare(`DELETE FROM series_info WHERE NOT EXISTS
    (SELECT 1 FROM posts p WHERE p.category = series_info.category AND p.series = series_info.name)`);
}

export async function nextEpisode(env, cat, series, exceptId = 0) {
  const r = await env.DB.prepare('SELECT MAX(episode) AS m FROM posts WHERE category = ? AND series = ? AND id <> ?')
    .bind(cat, series, exceptId).first();
  return (r && r.m ? r.m : 0) + 1;
}

const TOC_PER_PAGE = 30; // 목차 한 페이지의 회차 수
const seriesUrl = (cat, name) => `/?cat=${encodeURIComponent(cat)}&series=${encodeURIComponent(name)}`;
const num = (n) => Number(n || 0).toLocaleString('ko-KR');

function coverHtml(info, name, cls = 'nv-cover') {
  return info && info.cover
    ? `<img class="${cls}" src="${h(info.cover)}" alt="" loading="lazy" decoding="async">`
    : `<span class="${cls} nv-cover-empty" aria-hidden="true">${h(Array.from(name)[0] || '?')}</span>`;
}

async function seriesInfoMap(env, cat) {
  const { results } = await env.DB.prepare('SELECT * FROM series_info WHERE category = ?').bind(cat).all();
  return Object.fromEntries(results.map((r) => [r.name, r]));
}

// ---------- 작품 목록 (소설 카테고리 첫 화면) ----------
export async function novelCategoryPage(c, cat) {
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  const { results: works } = await c.env.DB.prepare(
    `SELECT series, COUNT(*) AS n, MAX(created_at) AS last
     FROM posts WHERE category = ? AND series IS NOT NULL AND series <> '' ${vis}
     GROUP BY series ORDER BY last DESC`).bind(cat).all();
  const { results: loose } = await c.env.DB.prepare(
    `SELECT id, title, created_at, is_private FROM posts WHERE category = ? AND (series IS NULL OR series = '') ${vis}
     ORDER BY created_at DESC LIMIT 50`).bind(cat).all();
  const info = await seriesInfoMap(c.env, cat);
  const name = categoryName(c.site, cat);

  const cards = works.map((w) => {
    const i = info[w.series];
    const status = (i && i.status) || '연재중';
    return `<li><a class="nv-work" href="${h(seriesUrl(cat, w.series))}">
      ${coverHtml(i, w.series)}
      <span class="nv-work-txt">
        <span class="nv-work-title">${h(w.series)}</span>
        <span class="nv-status s-${h(status)}">${h(status)}</span>
        ${i && i.synopsis ? `<span class="nv-work-syn">${h(mbSubstr(i.synopsis.replace(/\s+/g, ' '), 120))}</span>` : ''}
        <span class="nv-work-meta">${num(w.n)}화 · 최근 ${h(fmtDate(w.last, false))}</span>
      </span>
    </a></li>`;
  }).join('');

  const body = `<div class="list-head">
  <h1>${h(name)}</h1>
  <span class="count">${num(works.length)}</span>
</div>
${works.length ? `<ul class="nv-works">${cards}</ul>` : `<p class="empty">등록된 작품이 없습니다.${c.session.admin ? ` <a href="/write?cat=${encodeURIComponent(cat)}">첫 화 쓰기</a>` : ''}</p>`}
${loose.length ? `<section class="nv-loose"><h2>작품명이 없는 글</h2><ul>${loose.map((r) =>
    `<li><a href="/post?id=${r.id}">${r.is_private ? '🔒 ' : ''}${h(r.title)}</a> <span class="nv-date">${h(fmtDate(r.created_at, false))}</span></li>`).join('')}</ul>
  ${c.session.admin ? '<p class="hint">글을 수정해 작품명을 입력하면 해당 작품의 목차로 들어갑니다.</p>' : ''}</section>` : ''}`;

  return page(c, { title: name, activeCat: cat, bodyClass: 'novel' }, body);
}

// ---------- 작품 페이지 (소개 + 목차) ----------
export async function seriesPage(c, cat, series) {
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  const { results: eps } = await c.env.DB.prepare(
    `SELECT id, title, episode, char_count, created_at, is_private, views FROM posts
     WHERE category = ? AND series = ? ${vis} ORDER BY COALESCE(episode, 0) ASC, created_at ASC, id ASC`)
    .bind(cat, series).all();
  if (!eps.length) {
    return page(c, { title: series, activeCat: cat },
      `<p class="empty">작품을 찾을 수 없습니다. <a href="/?cat=${h(encodeURIComponent(cat))}">작품 목록</a></p>`, 404);
  }
  const i = (await c.env.DB.prepare('SELECT * FROM series_info WHERE category = ? AND name = ?')
    .bind(cat, series).first()) || {};
  const status = i.status || '연재중';
  const total = eps.reduce((a, e) => a + (e.char_count || 0), 0);
  const first = eps[0];

  // 목차는 TOC_PER_PAGE 화씩 나눔. 없는 페이지면 마지막 페이지
  const pages = Math.ceil(eps.length / TOC_PER_PAGE);
  const pageNo = Math.min(pages, Math.max(1, parseInt(c.url.searchParams.get('page'), 10) || 1));
  const shown = eps.slice((pageNo - 1) * TOC_PER_PAGE, pageNo * TOC_PER_PAGE);
  let paging = '';
  if (pages > 1) {
    const link = (n) => seriesUrl(cat, series) + (n > 1 ? `&page=${n}` : '');
    let start = Math.max(1, pageNo - 2);
    const end = Math.min(pages, start + 4);
    start = Math.max(1, end - 4);
    paging = '\n  <nav class="paging nv-paging" aria-label="페이지">';
    if (pageNo > 1) paging += `<a class="prev" href="${h(link(pageNo - 1))}">‹ 이전</a>`;
    for (let n = start; n <= end; n++) paging += `<a href="${h(link(n))}" class="${n === pageNo ? 'on' : ''}">${n}</a>`;
    if (pageNo < pages) paging += `<a class="next" href="${h(link(pageNo + 1))}">다음 ›</a>`;
    paging += '</nav>';
  }

  const toc = shown.map((e) => `<li><a href="/post?id=${e.id}" data-ep="${e.id}">
      <span class="nv-ep-title">${e.is_private ? '🔒 ' : ''}${h(e.title)}</span>
      <span class="nv-ep-meta"><span class="nv-m-last"></span><span class="nv-m-date">${h(fmtDate(e.created_at, false))}</span><span>${num(e.char_count)}자</span><span>Hit ${num(e.views)}</span></span>
    </a></li>`).join('');

  const adminTools = c.session.admin ? `<p class="nv-admin">
      <a href="/series/edit?cat=${h(encodeURIComponent(cat))}&amp;series=${h(encodeURIComponent(series))}">작품 정보 편집</a> ·
      <a href="/write?cat=${h(encodeURIComponent(cat))}&amp;series=${h(encodeURIComponent(series))}">다음 화 쓰기</a></p>` : '';

  // 이어서 읽기: 다른 페이지 회차여도 뜨게 전체 회차 번호를 넣어 둠
  const body = `<div class="nv-series" data-series-key="${h(cat + '|' + series)}" data-eps="${eps.map((e) => e.id).join(',')}">
  <header class="nv-hero">
    ${coverHtml(i, series, 'nv-hero-cover')}
    <div class="nv-hero-txt">
      <h1>${h(series)}</h1>
      <p class="nv-hero-meta"><span class="nv-status s-${h(status)}">${h(status)}</span> 총 ${num(eps.length)}화 · 공백 포함 ${num(total)}자</p>
      ${i.synopsis ? `<p class="nv-syn">${textToHtml(i.synopsis)}</p>` : ''}
      <div class="nv-hero-btns">
        <a class="btn primary" href="/post?id=${first.id}">처음부터 읽기</a>
        <a class="btn" href="#" data-continue hidden>이어서 읽기</a>
      </div>
      ${adminTools}
    </div>
  </header>
  <h2 class="nv-toc-h">목차</h2>
  <ol class="nv-toc">${toc}</ol>${paging}
</div>`;

  return page(c, {
    title: series, activeCat: cat, bodyClass: 'novel', desc: i.synopsis ? mbSubstr(i.synopsis, 150) : undefined,
    ogImage: i.cover || null,
    extraScripts: `<script src="/assets/novel.js?v=${ASSET_VER}"></script>`,
  }, body);
}

// ---------- 회차 읽기 화면 ----------
export async function episodeParts(c, post) {
  const vis = c.session.admin ? '' : 'AND is_private = 0';
  const series = post.series || '';
  let prev = null;
  let next = null;
  let tocPage = 1; // 이 회차가 있는 목차 페이지
  if (series) {
    const ep = post.episode ?? 0;
    // 번호 없는 화는 0화로 (NULL 은 < 비교에서 빠져 건너뛰어짐)
    const e = 'COALESCE(episode, 0)';
    prev = await c.env.DB.prepare(`SELECT id, title, episode FROM posts WHERE category = ? AND series = ? ${vis}
        AND (${e} < ? OR (${e} = ? AND (created_at < ? OR (created_at = ? AND id < ?))))
        ORDER BY ${e} DESC, created_at DESC, id DESC LIMIT 1`)
      .bind(post.category, series, ep, ep, post.created_at, post.created_at, post.id).first();
    next = await c.env.DB.prepare(`SELECT id, title, episode FROM posts WHERE category = ? AND series = ? ${vis}
        AND (${e} > ? OR (${e} = ? AND (created_at > ? OR (created_at = ? AND id > ?))))
        ORDER BY ${e} ASC, created_at ASC, id ASC LIMIT 1`)
      .bind(post.category, series, ep, ep, post.created_at, post.created_at, post.id).first();
    // 목차와 같은 순서로 앞의 화를 셈
    const before = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM posts WHERE category = ? AND series = ? ${vis}
        AND (${e} < ? OR (${e} = ? AND (created_at < ? OR (created_at = ? AND id < ?))))`)
      .bind(post.category, series, ep, ep, post.created_at, post.created_at, post.id).first();
    tocPage = Math.floor(before.n / TOC_PER_PAGE) + 1;
  }
  const chars = post.char_count ?? countChars(post.content);
  const tocUrl = series ? seriesUrl(post.category, series) + (tocPage > 1 ? `&page=${tocPage}` : '') : `/?cat=${encodeURIComponent(post.category)}`;
  const epLabel = post.episode != null ? `${post.episode}화` : '';

  const head = `<p class="nv-crumb"><a href="/?cat=${h(encodeURIComponent(post.category))}">${h(categoryName(c.site, post.category))}</a>${series ? ` › <a href="${h(tocUrl)}">${h(series)}</a>` : ''}</p>`;
  const fontTools = `<div class="nv-font" role="group" aria-label="글자 크기">
      <button type="button" data-font="-1" aria-label="글자 작게">가<small>−</small></button>
      <button type="button" data-font="1" aria-label="글자 크게">가<small>+</small></button>
    </div>`;
  const nav = `<nav class="nv-nav" aria-label="회차 이동">
    ${prev ? `<a class="nv-prev" href="/post?id=${prev.id}"><span>← 이전 화</span><b>${h(prev.title)}</b></a>` : '<span class="nv-prev off"><span>← 이전 화</span><b>첫 화입니다</b></span>'}
    <a class="nv-toc-btn" href="${h(tocUrl)}">목차</a>
    ${next ? `<a class="nv-next" href="/post?id=${next.id}"><span>다음 화 →</span><b>${h(next.title)}</b></a>` : '<span class="nv-next off"><span>다음 화 →</span><b>마지막 화입니다</b></span>'}
  </nav>`;
  return {
    head, fontTools, nav, chars,
    seriesKey: series ? `${post.category}|${series}` : '',
    epLabel,
  };
}

// ---------- 작품 정보 편집 (관리자) ----------
export async function seriesEdit(c) {
  requireAdmin(c);
  const cat = c.url.searchParams.get('cat') || '';
  const series = c.url.searchParams.get('series') || '';
  if (!isNovelCat(c.site, cat) || !series) throw new HttpError(404, '작품을 찾을 수 없습니다.');
  const db = c.env.DB;
  const exists = await db.prepare('SELECT COUNT(*) AS n FROM posts WHERE category = ? AND series = ?')
    .bind(cat, series).first();
  if (!exists.n) throw new HttpError(404, '작품을 찾을 수 없습니다.');
  let err = '';
  let draft = null;
  let mergeInto = '';

  if (c.request.method === 'POST') {
    const f = await readForm(c);
    await requireCsrf(c, f.get('csrf'));
    const newName = mbSubstr(String(f.get('name') || '').trim().replace(/\s+/g, ' '), 100);
    const status = STATUSES.includes(String(f.get('status'))) ? String(f.get('status')) : '연재중';
    const synopsis = mbSubstr(String(f.get('synopsis') || '').replace(/\r\n/g, '\n').trim(), 2000);
    const coverIn = String(f.get('cover') || '').trim();
    const cover = UPLOAD_IMG_RE.test(coverIn) ? coverIn : null;
    // 바꾼 이름의 작품이 이미 있으면 합치기 확인을 받고, 그 작품의 정보를 남김
    const target = newName && newName !== series
      ? await db.prepare('SELECT 1 AS x FROM posts WHERE category = ? AND series = ? LIMIT 1').bind(cat, newName).first()
      : null;
    if (!newName) err = '작품명을 입력하세요.';
    else if (target && f.get('merge') !== newName) {
      err = `「${newName}」 작품이 이미 있습니다. 합치려면 「합치기」에 체크한 뒤 다시 저장해 주세요.`;
      mergeInto = newName;
      draft = { name: newName, status, synopsis, cover };
    } else {
      const stmts = [];
      if (newName !== series) {
        // submit_tok 지움: 예전 새 글 화면이 옛 작품명으로 덮어쓰지 않게
        stmts.push(db.prepare('UPDATE posts SET series = ?, submit_tok = NULL WHERE category = ? AND series = ?')
          .bind(newName, cat, series));
        stmts.push(db.prepare('DELETE FROM series_info WHERE category = ? AND name = ?').bind(cat, series));
      }
      if (!target) {
        stmts.push(db.prepare(`INSERT INTO series_info (category, name, synopsis, cover, status) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(category, name) DO UPDATE SET synopsis = excluded.synopsis, cover = excluded.cover, status = excluded.status`)
          .bind(cat, newName, synopsis, cover, status));
      }
      await db.batch(stmts);
      return redirect(seriesUrl(cat, newName) + '#saved');
    }
  }

  const i = draft
    || (await db.prepare('SELECT * FROM series_info WHERE category = ? AND name = ?').bind(cat, series).first()) || {};
  const status = i.status || '연재중';
  const body = `<div class="form-page settings-page">
  <h1>작품 정보 편집</h1>
  ${err ? `<p class="error">${h(err)}</p>` : ''}
  <form method="post" class="stack" id="series-form" data-csrf="${h(c.csrf)}">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <label>작품명 <small>변경 시 작품의 모든 회차에 적용됩니다.</small>
      <input type="text" name="name" value="${h(draft ? draft.name : series)}" maxlength="100" required>
    </label>
    ${mergeInto ? `<label class="check"><input type="checkbox" name="merge" value="${h(mergeInto)}"> 「${h(mergeInto)}」 작품과 합치기 <small>회차가 한 목차로 모이고, 작품 정보는 「${h(mergeInto)}」의 것이 남습니다. 합친 뒤에는 되돌릴 수 없습니다.</small></label>` : ''}
    <label>연재 상태
      <select name="status">${STATUSES.map((s) => `<option ${s === status ? 'selected' : ''}>${s}</option>`).join('')}</select>
    </label>
    <label>줄거리·소개
      <textarea name="synopsis" rows="6" maxlength="2000">${h(i.synopsis || '')}</textarea>
    </label>
    <div class="nv-cover-edit">
      <span class="lbl">표지</span>
      <div class="nv-cover-row">
        <span class="nv-cover-preview">${i.cover ? `<img src="${h(i.cover)}" alt="">` : '<em>없음</em>'}</span>
        <input type="hidden" name="cover" value="${h(i.cover || '')}">
        <label class="btn sm">이미지 업로드<input type="file" accept="image/*" data-cover-file hidden></label>
        <button type="button" class="btn sm" data-cover-clear>이미지 삭제</button>
        <span class="hint" data-cover-status></span>
      </div>
      <p class="hint">세로 3:4 비율이 가장 잘 어울립니다. 업로드할 때 위치 정보는 자동으로 삭제됩니다.</p>
    </div>
    <div class="actions">
      <a class="btn" href="${h(seriesUrl(cat, series))}">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </form>
</div>`;
  return page(c, {
    title: '작품 정보 편집', noIndex: true, editPage: true, mainClass: 'container',
    extraScripts: `<script src="/assets/novel.js?v=${ASSET_VER}"></script>`,
  }, body);
}


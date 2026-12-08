// 글쓰기·수정·삭제
import {
  h, findCat, stars, mbSubstr, excerpt, plainText, firstImageSrc, nowKst, minutesAgo, errorList, randomHex, countsStaleStmt,
} from './lib.js';
import { HttpError, redirect, requireAdmin, requireCsrf, page, readForm } from './http.js';
import { isNovelCat, countChars, nextEpisode, seriesInfoCleanupStmt } from './novel.js';
import { postImagesStmts, forgetPostImagesStmt } from './images.js';
import { deleteCommentsStmt } from './comments.js';
import {
  editorScripts, TOO_LONG_MSG, editorBlock, MAX_CONTENT_BYTES, byteLen, IMG_MODE_SELECT, editorFormAttrs,
} from './editor-form.js';
import { POST_COLS } from './posts.js';

function validLocalDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d, hh, mi] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, hh, mi));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d
    && t.getUTCHours() === hh && t.getUTCMinutes() === mi;
}

// D1 은 한 줄이 2MB 를 넘으면 저장 못 함 → 넘치면 검색용 본문 뒷부분을 잘라 냄
const ROW_BUDGET = 1_950_000;

function fitSearchText(text, contentBytes) {
  const room = ROW_BUDGET - contentBytes;
  if (room <= 0) return '';
  const b = new TextEncoder().encode(text);
  if (b.length <= room) return text;
  return new TextDecoder().decode(b.subarray(0, room)).replace(/\uFFFD$/, '');
}

// ---------- 글쓰기 / 수정 ----------
function emptyPost(c, cat) {
  return {
    category: findCat(c.site, cat) ? cat : c.site.categories[0].key, title: '', content: '',
    game_title: '', platform: '', playtime: '', rating: null, is_private: 0, no_copy: 0, created_at: nowKst(),
    series: '', episode: null,
  };
}

async function loadPost(c, id) {
  const row = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
  if (!row) throw new HttpError(404, '글이 없습니다.');
  return row;
}

export async function writeForm(c, post = null, errors = []) {
  requireAdmin(c);
  const id = parseInt(c.url.searchParams.get('id'), 10) || 0;
  if (!post) post = id ? await loadPost(c, id) : emptyPost(c, c.url.searchParams.get('cat'));

  const { results: games } = await c.env.DB.prepare(
    "SELECT DISTINCT game_title FROM posts WHERE game_title IS NOT NULL AND game_title <> '' ORDER BY game_title").all();

  const cats = c.site.categories.slice();
  if (!findCat(c.site, post.category))
    cats.push({ key: post.category, name: post.category + ' (삭제된 카테고리)', game: false });
  const catOpts = cats.map((x) =>
    `<option value="${h(x.key)}" ${post.category === x.key ? 'selected' : ''}>${h(x.name)}</option>`).join('');
  const gameCats = c.site.categories.filter((x) => x.game).map((x) => x.key);
  const novelCats = c.site.categories.filter((x) => x.novel).map((x) => x.key);
  if (!id && !post.series && c.url.searchParams.get('series'))
    post.series = mbSubstr(c.url.searchParams.get('series'), 100);
  const { results: seriesList } = await c.env.DB.prepare(
    "SELECT DISTINCT series FROM posts WHERE series IS NOT NULL AND series <> '' ORDER BY series").all();

  let ratingOpts = '<option value="0">없음</option>';
  for (let i = 5; i >= 1; i--) ratingOpts += `<option value="${i}" ${parseInt(post.rating, 10) === i ? 'selected' : ''}>${stars(i)}</option>`;
  const dtLocal = String(post.created_at).slice(0, 16).replace(' ', 'T');

  const body = `<form id="write-form" method="post" action="/write${id ? '?id=' + id : ''}" autocomplete="off"
      ${editorFormAttrs(c, 'site-draft-' + (id || 'new'))}
      data-game-cats="${h(JSON.stringify(gameCats))}"
      data-novel-cats="${h(JSON.stringify(novelCats))}">
  <input type="hidden" name="csrf" value="${h(c.csrf)}">
  ${id ? '' : `<input type="hidden" name="submit_id" value="${c.submitTok || randomHex(16)}">`}
  ${id ? '' : `<input type="hidden" name="created_at_shown" value="${h(post.created_at_shown ?? dtLocal)}">`}
  ${id ? `<input type="hidden" name="base_updated" value="${h(post.updated_at || '')}">
  <input type="hidden" name="base_place" value="${h(post.base_place ?? JSON.stringify([post.category, post.series || '']))}">` : ''}
  <input type="hidden" id="content-field" value="${h(post.content)}">

  ${errorList(errors)}

  <div class="write-top">
    <select name="category" id="category" aria-label="카테고리">${catOpts}</select>
    <input type="text" name="title" class="title-input" placeholder="제목을 입력하세요" value="${h(post.title)}" required maxlength="255">
  </div>

  <fieldset id="novel-fields" class="game-fields novel-fields">
    <legend>연재 정보</legend>
    <label>작품명<input type="text" name="series" value="${h(post.series || '')}" list="series-list" maxlength="100"></label>
    <label>화수<input type="number" name="episode" value="${post.episode != null ? h(post.episode) : ''}" min="0" max="99999" placeholder="${id ? '비우면 지금 화수 그대로' : '비우면 자동 (다음 화)'}"></label>
    <datalist id="series-list">${seriesList.map((s) => `<option value="${h(s.series)}">`).join('')}</datalist>
  </fieldset>

  <fieldset id="game-fields" class="game-fields">
    <legend>게임 정보</legend>
    <label>게임명<input type="text" name="game_title" value="${h(post.game_title)}" list="game-list"></label>
    <label>플랫폼<input type="text" name="platform" value="${h(post.platform)}" placeholder="PC / PS5 / Switch"></label>
    <label>플레이 시간·진행도<input type="text" name="playtime" value="${h(post.playtime)}" placeholder="예: 32시간, 2회차"></label>
    <label>평점
      <select name="rating">${ratingOpts}</select>
    </label>
    <datalist id="game-list">${games.map((g) => `<option value="${h(g.game_title)}">`).join('')}</datalist>
  </fieldset>

  ${editorBlock(post.content)}

  <div class="write-bar">
    <div class="opts">
      ${IMG_MODE_SELECT}
      <label>작성일 <input type="datetime-local" name="created_at" value="${h(dtLocal)}"></label>
      <span class="opt-checks">
      <label class="check"><input type="checkbox" name="is_private" value="1" ${post.is_private ? 'checked' : ''}> 비공개</label>
      <label class="check" title="방문자가 이 글의 본문을 드래그·우클릭·복사하지 못하게 합니다 (관리자는 그대로)"><input type="checkbox" name="no_copy" value="1" ${post.no_copy ? 'checked' : ''}> 우클릭 금지</label>
      </span>
    </div>
    <div class="actions">
      <span id="upload-status" class="upload-status" aria-live="polite"></span>
      <a class="btn" href="${id ? '/post?id=' + id : '/list'}">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </div>
</form>`;

  return page(c, {
    title: id ? '글 수정' : '새 글', noIndex: true, bodyClass: 'page-write', mainClass: 'container wide',
    extraScripts: editorScripts(),
  }, body);
}

async function findThumb(env, html) {
  const src = firstImageSrc(html);
  if (!src) return null;
  if (src.startsWith('/uploads/')) {
    const key = src.slice('/uploads/'.length);
    for (const suffix of ['_t.webp', '_t.jpg']) {
      const cand = key.replace(/\.[a-z0-9]+$/i, suffix);
      if (cand !== key && await env.BUCKET.head(cand)) return '/uploads/' + cand;
    }
  }
  return mbSubstr(src, 500);
}

export async function writeSave(c) {
  requireAdmin(c);
  const urlId = parseInt(c.url.searchParams.get('id'), 10) || 0;
  let id = urlId;
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  // 중복 저장 방지: 같은 화면 번호(submit_id)로 10분 안에 다시 보내면 그 글을 고침
  const tok = !id && /^[0-9a-f]{32}$/.test(String(f.get('submit_id') || '')) ? String(f.get('submit_id')) : '';
  let staleTokOf = 0;
  if (tok) {
    const ex = await c.env.DB.prepare('SELECT id, updated_at FROM posts WHERE submit_tok = ?').bind(tok).first();
    const tenMinAgo = minutesAgo(10);
    if (ex && String(ex.updated_at || '') >= tenMinAgo) id = ex.id;
    else if (ex) staleTokOf = ex.id;
  }
  // 고치던 글이 이미 지워졌으면 404 대신 새 글 화면으로 (쓴 내용을 잃지 않게)
  let goneEarly = false;
  let goneAny = false;
  const old = id ? await loadPost(c, id).catch((e) => {
    if (e instanceof HttpError && e.status === 404) { goneAny = true; goneEarly = !!urlId; return null; }
    throw e;
  }) : null;
  if (goneAny) id = 0;
  if (goneEarly) c.url.searchParams.delete('id');

  const s = (k, max) => mbSubstr(String(f.get(k) ?? '').trim(), max);
  let category = String(f.get('category') ?? '');
  const askedCat = category;
  if (!findCat(c.site, category) && !(old && old.category === category)) category = c.site.categories[0].key;
  const catNote = goneEarly && askedCat && askedCat !== category
    ? ' 원래 카테고리가 없어져 카테고리를 바꿔 두었으니 확인해 주세요.' : '';
  const isGame = !!(findCat(c.site, category) || {}).game;
  const rating = parseInt(f.get('rating'), 10) || 0;
  const dt = String(f.get('created_at') ?? '');
  const dtUntouched = f.has('created_at_shown') && dt === String(f.get('created_at_shown'));
  const createdShown = !f.has('created_at_shown') ? '' : dtUntouched ? undefined : String(f.get('created_at_shown'));
  const data = {
    category,
    title: s('title', 255),
    content: String(f.get('content') ?? ''),
    game_title: isGame ? (s('game_title', 255) || null) : null,
    platform: isGame ? (s('platform', 100) || null) : null,
    playtime: isGame ? (s('playtime', 100) || null) : null,
    rating: isGame && rating >= 1 && rating <= 5 ? rating : null,
    is_private: f.get('is_private') ? 1 : 0,
    no_copy: f.get('no_copy') ? 1 : 0,
    // 분까지 같으면 원래 값(초 포함) 그대로 → 같은 분에 쓴 글끼리 순서가 바뀌지 않게
    created_at: !validLocalDateTime(dt) || dtUntouched ? (old ? old.created_at : nowKst())
      : old && String(old.created_at).slice(0, 16) === dt.replace('T', ' ') ? old.created_at
      : dt.replace('T', ' ') + ':00',
  };
  const isNovel = isNovelCat(c.site, category);
  data.series = isNovel ? (s('series', 100).replace(/\s+/g, ' ') || null) : null;
  const epIn = String(f.get('episode') ?? '').trim();
  data.episode = isNovel && /^\d{1,5}$/.test(epIn) ? parseInt(epIn, 10) : null;

  const errors = [];
  if (data.title === '') errors.push('제목을 입력하세요.');
  if (isNovel && !data.series) errors.push('연재 카테고리는 작품명을 입력하세요.');
  const contentBytes = byteLen(data.content);
  if (contentBytes > MAX_CONTENT_BYTES) errors.push(TOO_LONG_MSG);
  c.submitTok = tok;
  if (goneEarly && errors.length) errors.push('고치던 글은 이미 지워졌습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote);
  // 수정 충돌 방지: 화면을 열 때의 수정 시각(base_updated)이 지금 DB 와 같을 때만 저장
  const base = urlId && f.has('base_updated') ? String(f.get('base_updated')) : null;
  // + 카테고리·작품명(base_place): 이름 변경은 수정 시각을 바꾸지 않아 따로 확인
  const basePlaceRaw = base != null && f.has('base_place') ? String(f.get('base_place')) : null;
  let basePlace = null;
  try {
    const v = JSON.parse(basePlaceRaw);
    if (Array.isArray(v) && v.length === 2) basePlace = [String(v[0]), v[1] == null ? '' : String(v[1])];
  } catch { /* 잘못된 값 → 수정 시각만 확인 */ }
  if (errors.length) return writeForm(c, {
    ...(old || emptyPost(c, category)), ...data, ...(base != null ? { updated_at: base } : {}),
    base_place: basePlace ? basePlaceRaw : old ? JSON.stringify([old.category, old.series || '']) : undefined,
    created_at_shown: createdShown,
  }, errors);

  let autoEp = false;
  if (isNovel && data.episode == null) {
    autoEp = true;
    data.episode = old && old.series === data.series && old.category === category && old.episode != null
      ? old.episode : await nextEpisode(c.env, category, data.series, id);
  }
  data.char_count = countChars(data.content);
  const text = plainText(data.content);
  data.excerpt = excerpt(text, 200);
  data.body_text = fitSearchText(text, contentBytes);
  data.thumb = await findThumb(c.env, data.content);
  data.updated_at = nowKst();
  if (!id && tok) data.submit_tok = tok;
  // 일회용 번호를 지움 → 오래된 새 글 탭이 고친 내용을 덮어쓰지 않게
  else if (urlId) data.submit_tok = null;
  const cols = Object.keys(data);
  const vals = Object.values(data);
  let newId = id;
  // D1 batch 는 한 트랜잭션: 글 저장·사진 기록·글 수 다시 세기가 함께 되거나 함께 안 됨
  const guardSql = base != null ? ` AND updated_at = ?${basePlace ? " AND category = ? AND COALESCE(series, '') = ?" : ''}` : '';
  const guardArgs = base != null ? [base, ...(basePlace || [])] : [];
  const save = id
    ? c.env.DB.prepare(`UPDATE posts SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?${guardSql}`)
      .bind(...vals, id, ...guardArgs)
    : c.env.DB.prepare(`INSERT INTO posts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .bind(...vals);
  const leftSeries = old && old.series && (old.series !== data.series || old.category !== data.category);
  // 사진 기록도 같은 충돌 조건으로 (저장이 거절되면 비공개 사진이 공개로 바뀌지 않게)
  const guardedImgs = !!(id && base != null);
  const imgs = postImagesStmts(c.env, id || null, data.content, data.thumb, data.is_private,
    guardedImgs ? { sql: `EXISTS (SELECT 1 FROM posts WHERE id = ?${guardSql})`, args: [id, ...guardArgs] } : null);
  const goneWhileSaving = async (goneId) => {
    // 지워진 글 번호로 남은 사진 기록을 지움 (그 사진이 공개로 남지 않게)
    await forgetPostImagesStmt(c.env, goneId).run();
    c.submitTok = '';
    c.url.searchParams.delete('id');
    return writeForm(c, { ...emptyPost(c, category), ...(old || {}), ...data, id: 0, created_at_shown: createdShown },
      ['저장하는 사이 이 글이 지워져 저장하지 못했습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote]);
  };
  if (goneEarly) return goneWhileSaving(urlId);
  let r;
  try {
    const unTok = staleTokOf
      ? [c.env.DB.prepare('UPDATE posts SET submit_tok = NULL WHERE id = ? AND submit_tok = ?').bind(staleTokOf, tok)] : [];
    // 사진 기록: 수정은 UPDATE 앞(저장 전 수정 시각으로 확인), 새 글은 INSERT 뒤(MAX(id)로 새 번호)
    const before = guardedImgs ? imgs : [];
    const after = guardedImgs ? [] : imgs;
    [r] = (await c.env.DB.batch([
      ...unTok, ...before, save, ...after, countsStaleStmt(c.env),
      ...(leftSeries ? [seriesInfoCleanupStmt(c.env)] : []),
    ])).slice(unTok.length + before.length);
  } catch (e) {
    // 거의 동시에 두 번 보낸 저장: 먼저 들어간 글을 이번 내용으로 고침
    const dup = tok && /UNIQUE/i.test(String(e && e.message))
      && await c.env.DB.prepare('SELECT id, category, series, episode FROM posts WHERE submit_tok = ?').bind(tok).first();
    if (!dup) throw e;
    if (autoEp) data.episode = dup.series === data.series && dup.category === data.category
      ? dup.episode : await nextEpisode(c.env, category, data.series, dup.id);
    const upd = cols.filter((k) => k !== 'submit_tok');
    const moved = dup.series && (dup.series !== data.series || dup.category !== data.category);
    const [u] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE posts SET ${upd.map((k) => k + ' = ?').join(', ')} WHERE id = ?`)
        .bind(...upd.map((k) => data[k]), dup.id),
      ...postImagesStmts(c.env, dup.id, data.content, data.thumb, data.is_private), countsStaleStmt(c.env),
      ...(moved ? [seriesInfoCleanupStmt(c.env)] : []),
    ]);
    if (!u.meta.changes) return goneWhileSaving(dup.id);
    return redirect(`/post?id=${dup.id}#saved`);
  }
  if (id && !r.meta.changes) {
    const cur = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
    if (!cur) return goneWhileSaving(id);
    const { updated_at: _u, submit_tok: _t, ...mine } = data;
    if (basePlace && (askedCat === basePlace[0] || askedCat !== category)) mine.category = cur.category;
    if (basePlace && (data.series || '') === basePlace[1]) mine.series = cur.series;
    return writeForm(c, { ...cur, ...mine, base_place: JSON.stringify([cur.category, cur.series || '']) }, [
      '이 글을 연 뒤에 다른 창이나 기기에서(또는 이 화면에서 앞서 저장해) 글이 바뀌었습니다. 아래는 지금 쓰신 내용입니다. 이대로 저장하면 그 사이 바뀐 내용을 덮어씁니다.',
    ]);
  }
  if (!id) newId = r.meta.last_row_id;
  return redirect(`/post?id=${newId}#saved`);
}

// ---------- 삭제 ----------
export async function deletePost(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/list');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const delId = parseInt(f.get('id'), 10) || 0;
  // 한 묶음(트랜잭션)으로: 지운 글의 사진이 공개로 남거나 댓글만 남는 일이 없게
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(delId),
    deleteCommentsStmt(c.env, delId),
    forgetPostImagesStmt(c.env, delId),
    countsStaleStmt(c.env),
    seriesInfoCleanupStmt(c.env),
  ]);
  return redirect('/list');
}

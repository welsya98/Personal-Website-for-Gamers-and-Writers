import { h, findCat, stars, mbSubstr, excerpt, plainText, firstImageSrc, nowKst, minutesAgo, errorList, randomHex, countsStaleStmt } from './lib.js';
import { HttpError, redirect, requireAdmin, requireCsrf, page, readForm } from './http.js';
import { isNovelCat, countChars, nextEpisode, seriesInfoCleanupStmt } from './novel.js';
import { postImagesStmts, forgetPostImagesStmt } from './images.js';
import { deleteCommentsStmt } from './comments.js';
import { editorScripts, TOO_LONG_MSG, editorBlock, MAX_CONTENT_BYTES, byteLen, IMG_MODE_SELECT, editorFormAttrs } from './editor-form.js';
import { POST_COLS } from './posts.js';

/** 글 작성 날짜 칸 값('YYYY-MM-DDTHH:MM')이 실제 있는 날짜·시각인지 (13월·2월 31일 같은 값은 거부 → 지금 시각으로) */
function validLocalDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(v);
  if (!m) return false;
  const [y, mo, d, hh, mi] = m.slice(1).map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d, hh, mi));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && t.getUTCHours() === hh && t.getUTCMinutes() === mi;
}

// D1 은 한 줄(글 하나)이 2MB 를 넘으면 저장하지 못함 → 본문 + 검색용 본문이 이 안에 들어가게
// (나머지 칸(제목·요약문 등)을 위해 50KB 남김). 넘치면 검색용 본문 뒷부분을 잘라 냄 (아주 긴 글은 뒷부분이 검색에서 빠짐)
const ROW_BUDGET = 1_950_000;

function fitSearchText(text, contentBytes) {
  const room = ROW_BUDGET - contentBytes;
  if (room <= 0) return '';
  const b = new TextEncoder().encode(text);
  if (b.length <= room) return text;
  return new TextDecoder().decode(b.subarray(0, room)).replace(/\uFFFD$/, ''); // 잘린 글자 조각은 버림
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
  // 지금은 없는 카테고리의 글을 수정할 때도 원래 값이 보이도록
  if (!findCat(c.site, post.category)) cats.push({ key: post.category, name: post.category + ' (삭제된 카테고리)', game: false });
  const catOpts = cats.map((x) =>
    `<option value="${h(x.key)}" ${post.category === x.key ? 'selected' : ''}>${h(x.name)}</option>`).join('');
  const gameCats = c.site.categories.filter((x) => x.game).map((x) => x.key);
  const novelCats = c.site.categories.filter((x) => x.novel).map((x) => x.key);
  // 작품 목록에서 "다음 화 쓰기"로 왔으면 작품명 미리 채움
  if (!id && !post.series && c.url.searchParams.get('series')) post.series = mbSubstr(c.url.searchParams.get('series'), 100);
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

/** 본문 첫 이미지 → 목록 썸네일 (R2에 _t 파일이 있으면 그것을 사용) */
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
  const urlId = parseInt(c.url.searchParams.get('id'), 10) || 0; // 글 고치기 화면에서 보냄
  let id = urlId;
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  // 새 글: 글쓰기 화면마다 붙은 일회용 번호(submit_id)를 글에 함께 저장해 둠.
  // 같은 화면에서 또 보낸 저장(느린 연결에서 다시 누름, 저장 뒤 뒤로 가기로 돌아와 고쳐서 다시 저장 등)은
  // 새 글을 또 만들지 않고 "그 번호로 저장된 글"을 고치는 것으로 처리 (회차 번호·작품 정리·작성일도 글 고치기와 똑같이).
  // 그 글을 그사이 지웠으면 새 글로. 다른 글은 건드리지 않음.
  // 단 그 글을 마지막으로 저장한 지 10분이 지났으면, 다시 보낸 저장이 아니라 그 화면(뒤로 가기로 돌아온 화면 등)에 다른 글을 새로 쓴 것으로 보고
  // 새 글로 저장 (예: 1화를 저장한 뒤 뒤로 가서 2화를 써도 1화를 덮어쓰지 않게). 그 글의 번호는 떼어 냄
  const tok = !id && /^[0-9a-f]{32}$/.test(String(f.get('submit_id') || '')) ? String(f.get('submit_id')) : '';
  let staleTokOf = 0;
  if (tok) {
    const ex = await c.env.DB.prepare('SELECT id, updated_at FROM posts WHERE submit_tok = ?').bind(tok).first();
    const tenMinAgo = minutesAgo(10);
    if (ex && String(ex.updated_at || '') >= tenMinAgo) id = ex.id;
    else if (ex) staleTokOf = ex.id;
  }
  // 글 고치기 화면에서 보냈는데 그 글이 이미 지워졌으면: 404 로 끝내지 않고(쓴 내용을 잃음) 아래에서 새 글 화면으로 다시 보여 줌
  let goneEarly = false;
  // (같은 화면에서 다시 보낸 저장이 가리키는 글이 바로 그사이 지워진 경우도 404 로 끝내지 않고 새 글로 저장)
  let goneAny = false;
  const old = id ? await loadPost(c, id).catch((e) => { if (e instanceof HttpError && e.status === 404) { goneAny = true; goneEarly = !!urlId; return null; } throw e; }) : null;
  if (goneAny) id = 0;
  if (goneEarly) c.url.searchParams.delete('id'); // (아래에서 화면을 다시 그릴 때 지워진 글의 고치기 화면이 아니라 새 글 화면으로)

  const s = (k, max) => mbSubstr(String(f.get(k) ?? '').trim(), max);
  let category = String(f.get('category') ?? '');
  // 존재하는 카테고리이거나, 수정 중인 글의 원래 카테고리만 허용
  const askedCat = category;
  if (!findCat(c.site, category) && !(old && old.category === category)) category = c.site.categories[0].key;
  // (지워진 글의 카테고리까지 없어졌으면 첫 카테고리로 바뀜 → 아래 안내에 덧붙임)
  const catNote = goneEarly && askedCat && askedCat !== category ? ' 원래 카테고리가 없어져 카테고리를 바꿔 두었으니 확인해 주세요.' : '';
  const isGame = !!(findCat(c.site, category) || {}).game;
  const rating = parseInt(f.get('rating'), 10) || 0;
  const dt = String(f.get('created_at') ?? '');
  // 새 글의 작성일 칸에는 글쓰기 화면을 연 시각이 미리 채워져 있음 → 손대지 않았으면 저장하는 지금 시각으로 (오래 쓰다 저장해도 그 시각이 되게)
  // (같은 새 글을 두 번 보내 이미 저장된 글을 고치게 된 경우엔 처음 저장한 시각 그대로. 고치는 글의 화면에는 이 칸이 없음)
  const dtUntouched = f.has('created_at_shown') && dt === String(f.get('created_at_shown'));
  // 오류·"그사이 지워짐"으로 다시 그린 새 글 화면에 실어 보낼 '처음 보여 준 작성일'
  //  - 손대지 않았으면 기본값(다시 그린 화면의 작성일 = 저장 시각) → 다시 저장해도 '손대지 않음'
  //  - 직접 고쳤으면 처음 값 그대로 → 다시 저장해도 고친 날짜가 지켜짐 (예전엔 고친 날짜가 '처음 보여 준 값'이 되어 저장 시각으로 바뀌었음)
  //  - 고치던 글이 지워져 새 글로 바뀌면 빈 값 → 화면에 남은 그 글의 작성일이 지켜짐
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
    // 작성일 칸을 비웠거나 잘못 적었으면: 새 글은 지금, 고치는 글은 원래 작성일 그대로
    // 작성일 칸은 분까지만 보이므로, 고치는 글에서 분까지 같으면 원래 값(초 포함)을 그대로 → 같은 분에 쓴 글끼리 순서가 바뀌지 않게
    // 새 글에서 작성일 칸을 손대지 않았어도 지금
    created_at: !validLocalDateTime(dt) || dtUntouched ? (old ? old.created_at : nowKst())
      : old && String(old.created_at).slice(0, 16) === dt.replace('T', ' ') ? old.created_at
      : dt.replace('T', ' ') + ':00',
  };
  // 소설 연재 카테고리: 작품명 + 화수(비우면 그 작품의 다음 화)
  const isNovel = isNovelCat(c.site, category);
  data.series = isNovel ? (s('series', 100).replace(/\s+/g, ' ') || null) : null;
  const epIn = String(f.get('episode') ?? '').trim();
  data.episode = isNovel && /^\d{1,5}$/.test(epIn) ? parseInt(epIn, 10) : null;

  const errors = [];
  if (data.title === '') errors.push('제목을 입력하세요.');
  if (isNovel && !data.series) errors.push('연재 카테고리는 작품명을 입력하세요.');
  const contentBytes = byteLen(data.content);
  if (contentBytes > MAX_CONTENT_BYTES) errors.push(TOO_LONG_MSG);
  c.submitTok = tok; // 입력 오류로 다시 그린 화면도 같은 번호 → 고쳐서 다시 보내도 글이 하나만
  if (goneEarly && errors.length) errors.push('고치던 글은 이미 지워졌습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote);
  // 고치는 글(글 고치기 화면): 이 화면을 열 때의 수정 시각(base_updated). 아래 저장은 지금 DB 의 수정 시각이 이것과 같을 때만 함
  //  (새 글 화면에서 다시 보낸 저장은 확인하지 않음: 그 화면이 처음 만든 글이므로)
  const base = urlId && f.has('base_updated') ? String(f.get('base_updated')) : null;
  // + 그때의 카테고리·작품명(base_place): 작품명 바꾸기·카테고리 주소 바꾸기·카테고리 지우기는 글의 수정 시각을 바꾸지 않으므로 따로 확인
  //   (안 하면 고치기 화면을 연 사이 작품명을 A→B 로 바꾼 경우, 이 회차만 옛 작품명 A 로 떨어져 나감)
  const basePlaceRaw = base != null && f.has('base_place') ? String(f.get('base_place')) : null;
  let basePlace = null;
  try { const v = JSON.parse(basePlaceRaw); if (Array.isArray(v) && v.length === 2) basePlace = [String(v[0]), v[1] == null ? '' : String(v[1])]; } catch { /* 없거나 잘못된 값 → 수정 시각만 확인 */ }
  // 입력 오류로 다시 그린 화면에도 처음 받은 기준(시각·카테고리·작품명)을 그대로 넘김
  //  → 고쳐서 다시 저장할 때도, 그사이 다른 곳에서 고친 내용을 확인 없이 덮어쓰지 않게
  if (errors.length) return writeForm(c, { ...(old || emptyPost(c, category)), ...data, ...(base != null ? { updated_at: base } : {}), base_place: basePlace ? basePlaceRaw : old ? JSON.stringify([old.category, old.series || '']) : undefined, created_at_shown: createdShown }, errors);

  // (화수를 비웠을 때: 같은 작품의 글을 고치는 중이면 원래 화수 그대로 — 같은 화면에서 다시 저장한 새 회차가 그사이 생긴 회차 뒤로 밀리지 않게)
  let autoEp = false;
  if (isNovel && data.episode == null) {
    autoEp = true;
    data.episode = old && old.series === data.series && old.category === category && old.episode != null
      ? old.episode : await nextEpisode(c.env, category, data.series, id);
  }
  data.char_count = countChars(data.content);
  // 태그를 뺀 글자는 한 번만 만들어 요약문과 검색용 본문에 같이 씀
  const text = plainText(data.content);
  data.excerpt = excerpt(text, 200);
  data.body_text = fitSearchText(text, contentBytes);
  data.thumb = await findThumb(c.env, data.content);
  data.updated_at = nowKst();
  if (!id && tok) data.submit_tok = tok; // 새 글에만
  // 글 고치기 화면에서 고치면 일회용 번호는 지움 → 그 뒤에 예전 새 글 화면(오래된 탭·뒤로 가기)에서 다시 저장해도
  // 고친 내용을 예전 내용으로 덮어쓰지 않고 새 글로 저장됨
  else if (urlId) data.submit_tok = null;
  const cols = Object.keys(data);
  const vals = Object.values(data);
  let newId = id;
  // 고치는 글은 base(위)와 지금 DB 의 수정 시각(+ 카테고리·작품명)이 같을 때만 저장 → 다른 창·기기에서 먼저 고친 내용을 모르고 덮어쓰지 않게 (다르면 아래에서 안내)
  // 글 저장과 "글 수 다시 세기" 표시를 한 묶음으로 (카테고리·비공개가 바뀌면 메뉴의 글 수도 바뀌므로)
  const guardSql = base != null ? ` AND updated_at = ?${basePlace ? " AND category = ? AND COALESCE(series, '') = ?" : ''}` : '';
  const guardArgs = base != null ? [base, ...(basePlace || [])] : [];
  const save = id
    ? c.env.DB.prepare(`UPDATE posts SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?${guardSql}`).bind(...vals, id, ...guardArgs)
    : c.env.DB.prepare(`INSERT INTO posts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals);
  // 회차를 다른 작품·카테고리로 옮겼으면, 회차가 하나도 안 남은 원래 작품의 정보도 정리
  const leftSeries = old && old.series && (old.series !== data.series || old.category !== data.category);
  // 이 글이 쓰는 이미지 기록 (비공개 글 사진 보호·안 쓰는 사진 정리용): 글 저장과 같은 묶음으로
  //  기준 확인이 있는 저장은 사진 기록도 같은 조건일 때만 바꿈 (글 저장보다 먼저 실행 — 같은 묶음 안이라 조건 결과가 글 저장과 똑같음)
  //  → 저장을 거절하면 사진 기록도 그대로 (거절된 화면의 내용으로 잠깐이라도 바뀌어 비공개 사진이 공개로 보이는 일이 없게)
  const guardedImgs = !!(id && base != null);
  const imgs = postImagesStmts(c.env, id || null, data.content, data.thumb, data.is_private,
    guardedImgs ? { sql: `EXISTS (SELECT 1 FROM posts WHERE id = ?${guardSql})`, args: [id, ...guardArgs] } : null);
  // 고치려던 글이 저장하는 바로 그사이 지워졌으면(고칠 글이 없음 — 글 고치기 화면이든, 같은 화면에서 다시 보낸 저장이든):
  // 쓴 내용을 그대로 둔 화면을 다시 보여 줌 → 다시 저장하면 새 글. (없는 글로 넘어가 "저장됨"으로 처리하지 않음)
  const goneWhileSaving = async (goneId) => {
    await forgetPostImagesStmt(c.env, goneId).run(); // (방금 묶음이 지워진 글 번호로 남긴 사진 기록을 지움: 그 사진이 공개 글의 것으로 남지 않게)
    c.submitTok = '';
    c.url.searchParams.delete('id'); // (새 글 화면으로 다시 그림)
    return writeForm(c, { ...emptyPost(c, category), ...(old || {}), ...data, id: 0, created_at_shown: createdShown }, ['저장하는 사이 이 글이 지워져 저장하지 못했습니다. 다시 저장하면 새 글로 저장됩니다.' + catNote]);
  };
  if (goneEarly) return goneWhileSaving(urlId);
  let r;
  try {
    const unTok = staleTokOf ? [c.env.DB.prepare('UPDATE posts SET submit_tok = NULL WHERE id = ? AND submit_tok = ?').bind(staleTokOf, tok)] : [];
    // (조건을 건 사진 기록은 글 저장 앞에: 저장 전의 수정 시각으로 확인해야 하므로. 새 글의 사진 기록은 방금 만든 글 번호를 쓰므로 글 저장 뒤에)
    const before = guardedImgs ? imgs : [];
    const after = guardedImgs ? [] : imgs;
    [r] = (await c.env.DB.batch([...unTok, ...before, save, ...after, countsStaleStmt(c.env), ...(leftSeries ? [seriesInfoCleanupStmt(c.env)] : [])])).slice(unTok.length + before.length);
  } catch (e) {
    // 같은 화면에서 거의 동시에 두 번 보낸 저장: 먼저 들어간 쪽이 이 번호를 차지함(같은 번호는 한 글에만)
    // → 이번 내용으로 그 글을 고침 (늦게 온 쪽의 내용이 버려지지 않게)
    const dup = tok && /UNIQUE/i.test(String(e && e.message)) && await c.env.DB.prepare('SELECT id, category, series, episode FROM posts WHERE submit_tok = ?').bind(tok).first();
    if (!dup) throw e;
    // 화수를 비워 자동으로 정했으면: 같은 작품이면 먼저 들어간 쪽의 화수 그대로(이쪽은 그 글이 생긴 뒤에 세어 한 화 뒤로 밀렸을 수 있음),
    // 작품·카테고리를 바꿨으면 바뀐 작품에서 다시 셈
    if (autoEp) data.episode = dup.series === data.series && dup.category === data.category ? dup.episode : await nextEpisode(c.env, category, data.series, dup.id);
    const upd = cols.filter((k) => k !== 'submit_tok');
    const moved = dup.series && (dup.series !== data.series || dup.category !== data.category);
    const [u] = await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE posts SET ${upd.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...upd.map((k) => data[k]), dup.id),
      ...postImagesStmts(c.env, dup.id, data.content, data.thumb, data.is_private), countsStaleStmt(c.env),
      ...(moved ? [seriesInfoCleanupStmt(c.env)] : []),
    ]);
    if (!u.meta.changes) return goneWhileSaving(dup.id);
    return redirect(`/post?id=${dup.id}#saved`);
  }
  if (id && !r.meta.changes) {
    // 다른 곳에서 먼저 고쳐졌거나(수정 시각이 다름) 그 사이 지워진 글 → 저장하지 않고, 쓴 내용은 그대로 화면에 다시 보여 줌
    // (이 화면은 #saved 로 가지 않으므로 편집기의 임시 저장본도 남음. 다시 저장하면 그때의 최신 글 위에 덮어씀)
    const cur = await c.env.DB.prepare(`SELECT ${POST_COLS} FROM posts WHERE id = ?`).bind(id).first();
    if (!cur) return goneWhileSaving(id);
    const { updated_at: _u, submit_tok: _t, ...mine } = data; // (수정 시각·일회용 번호는 빼고 쓴 내용만: 다시 그린 화면의 기준 시각은 cur 의 것)
    // 카테고리·작품명은 이 화면에서 손대지 않았으면(또는 카테고리 주소가 바뀌어 찾지 못했으면) 지금 값으로 맞춤
    //  (다른 곳에서 작품명을 바꿨거나 카테고리 주소를 바꾼 경우, 다시 저장해도 옛 이름·첫 카테고리로 옮겨지지 않게)
    if (basePlace && (askedCat === basePlace[0] || askedCat !== category)) mine.category = cur.category;
    if (basePlace && (data.series || '') === basePlace[1]) mine.series = cur.series;
    // (다시 그린 화면의 기준 카테고리·작품명은 지금 DB 값: 이 화면에서 고른 값으로 두면 다음 저장도 계속 "바뀜"으로 거절됨)
    return writeForm(c, { ...cur, ...mine, base_place: JSON.stringify([cur.category, cur.series || '']) }, ['이 글을 연 뒤에 다른 창이나 기기에서(또는 이 화면에서 앞서 저장해) 글이 바뀌었습니다. 아래는 지금 쓰신 내용입니다. 이대로 저장하면 그 사이 바뀐 내용을 덮어씁니다.']);
  }
  if (!id) newId = r.meta.last_row_id;
  return redirect(`/post?id=${newId}#saved`); // #saved: 저장이 끝났다는 표시 → 편집기의 임시 저장본을 지움 (site.js)
}

// ---------- 삭제 ----------
export async function deletePost(c) {
  requireAdmin(c);
  if (c.request.method !== 'POST') return redirect('/list');
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const delId = parseInt(f.get('id'), 10) || 0;
  // 글 삭제 + 그 글의 댓글·사진 기록 + 글 수 다시 세기 표시 + 마지막 회차였다면 그 작품의 정보 정리를 한 묶음으로
  // (중간에 실패해 지운 글의 사진이 계속 "쓰는 중"으로 남아 공개되거나, 댓글만 남는 일이 없게)
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM posts WHERE id = ?').bind(delId),
    deleteCommentsStmt(c.env, delId),
    forgetPostImagesStmt(c.env, delId),
    countsStaleStmt(c.env),
    seriesInfoCleanupStmt(c.env),
  ]);
  // 참고: 본문에 쓰였던 이미지는 R2에 그대로 남습니다.
  return redirect('/list');
}

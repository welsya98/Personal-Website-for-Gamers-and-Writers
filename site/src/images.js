// 글에 쓰인 이미지 기록(post_images): 비공개 글 사진 보호, 안 쓰는 사진 정리에 사용
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS post_images (key TEXT NOT NULL, post_id INTEGER NOT NULL, is_private INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, post_id))',
  'CREATE INDEX IF NOT EXISTS idx_post_images_post ON post_images (post_id)',
];

// 올린 지 이 기간이 안 된 사진은 정리 대상에서 뺌 (아직 저장 안 한 글쓰기·임시저장 중일 수 있음)
export const CLEAN_MIN_AGE_DAYS = 3;

/** 본문 HTML에서 /uploads/... 이미지 키 목록 (+ 같은 이름의 썸네일) */
function extractKeys(html) {
  const keys = new Set();
  const re = /\/uploads\/(\d{4}\/\d{2}\/[\w-]+\.(?:jpg|png|gif|webp|avif))/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const k = m[1];
    keys.add(k);
    if (!/_t\.\w+$/.test(k)) {
      keys.add(k.replace(/\.\w+$/, '_t.webp'));
      keys.add(k.replace(/\.\w+$/, '_t.jpg'));
    }
  }
  return [...keys];
}

// postId 가 null 이면 "방금 새로 넣은 글"(같은 묶음 안에서 바로 앞에 저장한 새 글 = 가장 큰 번호)
function keysFor(html, thumb) {
  const keys = new Set(extractKeys(html));
  if (thumb && String(thumb).startsWith('/uploads/')) keys.add(String(thumb).slice('/uploads/'.length));
  return [...keys];
}
function rowsFor(env, postId, html, thumb, isPrivate) {
  return keysFor(html, thumb).map((k) => (postId == null
    ? env.DB.prepare('INSERT OR REPLACE INTO post_images (key, post_id, is_private) VALUES (?, (SELECT MAX(id) FROM posts), ?)').bind(k, isPrivate ? 1 : 0)
    : env.DB.prepare('INSERT OR REPLACE INTO post_images (key, post_id, is_private) VALUES (?, ?, ?)').bind(k, postId, isPrivate ? 1 : 0)));
}

/**
 * 글 저장과 같은 묶음(한 번의 처리)에 넣을 이미지 기록 문장. 사진이 너무 많으면 null (→ 저장 뒤 syncPostImages 로 따로)
 * 한 묶음이면 글만 저장되고 이미지 기록이 빠지는 일이 없음 (빠지면 비공개 글 사진이 공개되거나 "사진 정리"에서 지워질 수 있음)
 * postId: 고치는 글의 번호. 새 글이면 null (새 글 INSERT 바로 뒤에 넣어야 함)
 */
export function postImagesStmts(env, postId, html, thumb, isPrivate) {
  const rows = rowsFor(env, postId, html, thumb, isPrivate);
  if (rows.length > 80) return null;
  return postId == null ? rows : [env.DB.prepare('DELETE FROM post_images WHERE post_id = ?').bind(postId), ...rows];
}

/** 설치(/install) 때 한 번 실행 */
export async function ensurePostImages(env) {
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
}

/**
 * 글을 저장한 뒤 그 글의 이미지 기록을 새로 씀 (사진이 아주 많아 글 저장과 한 묶음에 넣지 못한 경우)
 * 새 기록을 먼저 넣고, 그다음에 이 글에서 빠진 사진의 기록만 지움
 *  → 쓰는 도중(또는 중간에 실패해도) 이 글의 사진이 잠깐이라도 "안 쓰는 사진"이 되어 방문자에게 안 보이거나 정리되는 일이 없음
 */
export async function syncPostImages(env, postId, html, thumb, isPrivate) {
  const rows = rowsFor(env, postId, html, thumb, isPrivate);
  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50));
  await env.DB.prepare('DELETE FROM post_images WHERE post_id = ? AND key NOT IN (SELECT value FROM json_each(?))')
    .bind(postId, JSON.stringify(keysFor(html, thumb))).run();
}

/** 글을 지울 때 그 글의 사진 기록도 지우는 문장 (글 삭제와 같은 묶음에 넣음) */
export const forgetPostImagesStmt = (env, postId) => env.DB.prepare('DELETE FROM post_images WHERE post_id = ?').bind(postId);

/**
 * 사진을 누가 볼 수 있는지 (사진 응답의 접근 검사·캐시 방식을 정함)
 *  'public'  : 공개 글이 쓰거나, 사이트 꾸미기(첫 페이지·프로필 사진·파비콘·소설 표지)에 쓰는 사진 → 누구나 봄
 *  'private' : 비공개 글에만 쓰이는 사진 → 관리자만 봄
 *  'unused'  : 아직 어디에도 안 쓰인 사진 (글을 쓰는 중이라 저장 전일 수 있음 → 비공개 글 사진일 수도 있음)
 */
export async function imageVisibility(env, key) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(is_private) AS p FROM post_images WHERE key = ?').bind(key).first();
  if (r.n && r.p !== 1) return 'public';
  // 비공개 글에도 쓰였지만 첫 페이지·프로필 사진 등에도 쓰였다면 그쪽은 모두가 보는 화면이라 공개
  if (await isSiteImage(env, key)) return 'public';
  return r.n ? 'private' : 'unused';
}

/** 글이 아니라 사이트 꾸미기(첫 페이지 내용·프로필 페이지·파비콘·소설 표지)에 쓰는 사진인지 */
async function isSiteImage(env, key) {
  const path = '/uploads/' + key;
  const s = await env.DB.prepare(`SELECT 1 AS x FROM settings
      WHERE k IN ('home_html', 'profile_data', 'favicon') AND instr(v, ?) > 0 LIMIT 1`).bind(path).first();
  if (s) return true;
  return !!(await env.DB.prepare('SELECT 1 AS x FROM series_info WHERE cover = ? LIMIT 1').bind(path).first());
}

/** 어느 글(+프로필·첫 페이지)에서도 쓰지 않고, 올린 지 CLEAN_MIN_AGE_DAYS일이 지난 사진 */
export async function findUnusedImages(env) {
  const used = new Set();
  const { results } = await env.DB.prepare('SELECT DISTINCT key FROM post_images').all();
  for (const r of results) used.add(r.key);
  // 프로필 페이지 사진
  const pd = await env.DB.prepare("SELECT v FROM settings WHERE k = 'profile_data'").first();
  for (const k of extractKeys(pd && pd.v)) used.add(k);
  // 첫 페이지 내용(첫 페이지 편집)에 넣은 사진
  const hm = await env.DB.prepare("SELECT v FROM settings WHERE k = 'home_html'").first();
  for (const k of extractKeys(hm && hm.v)) used.add(k);
  // 파비콘
  const fv = await env.DB.prepare("SELECT v FROM settings WHERE k = 'favicon'").first();
  for (const k of extractKeys(fv && fv.v)) used.add(k);
  // 소설 작품 표지
  const { results: covers } = await env.DB.prepare('SELECT cover FROM series_info WHERE cover IS NOT NULL').all();
  for (const r of covers) for (const k of extractKeys(r.cover)) used.add(k);

  const cutoff = Date.now() - CLEAN_MIN_AGE_DAYS * 86400e3;
  const unused = [];
  let cursor;
  do {
    const page = await env.BUCKET.list({ cursor, limit: 1000 });
    for (const o of page.objects) {
      if (!used.has(o.key) && new Date(o.uploaded).getTime() < cutoff) unused.push({ key: o.key, size: o.size });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return unused;
}

export async function deleteImages(env, keys) {
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
}

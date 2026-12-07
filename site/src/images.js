// 글에 쓰인 이미지 기록(post_images): 비공개 글 사진 보호, 안 쓰는 사진 정리에 사용
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS post_images (key TEXT NOT NULL, post_id INTEGER NOT NULL, is_private INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, post_id))',
  'CREATE INDEX IF NOT EXISTS idx_post_images_post ON post_images (post_id)',
];

// 올린 지 이 기간이 안 된 사진은 정리 대상에서 뺌 (아직 저장 안 한 글쓰기·임시저장 중일 수 있음)
export const CLEAN_MIN_AGE_DAYS = 3;

/** 본문 HTML에서 /uploads/... 이미지 키 목록 (+ 원본 사진의 목록용 썸네일 이름) */
function extractKeys(html) {
  const keys = new Set();
  const re = /\/uploads\/(\d{4}\/\d{2}\/[\w-]+\.(?:jpg|png|gif|webp|avif))/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const k = m[1];
    keys.add(k);
    // 원본 사진에는 목록용 썸네일(_t.webp 또는 _t.jpg, 올릴 때 브라우저가 고름)이 함께 있음 → 나중에 첫 사진이 되면 쓰이므로 함께 기록.
    // 휴대폰용 중간 크기(_m)·썸네일(_t) 자신에게는 썸네일이 없음
    if (!/_[tm]\.\w+$/.test(k)) {
      keys.add(k.replace(/\.\w+$/, '_t.webp'));
      keys.add(k.replace(/\.\w+$/, '_t.jpg'));
    }
  }
  return [...keys];
}

function keysFor(html, thumb) {
  const keys = new Set(extractKeys(html));
  if (thumb && String(thumb).startsWith('/uploads/')) keys.add(String(thumb).slice('/uploads/'.length));
  return [...keys];
}

/**
 * 글 저장과 같은 묶음(한 번의 처리)에 넣을 이미지 기록 문장. 사진이 몇 장이든 문장 수는 같음 (키 목록을 JSON 하나로 넘김)
 * 한 묶음이라 글만 저장되고 이미지 기록이 빠지는 일이 없음 (빠지면 비공개 글 사진이 공개되거나 "사진 정리"에서 지워질 수 있음)
 * submitTok: 새 글의 일회용 저장 번호 (app.js writeSave)
 * postId: 고치는 글의 번호. 새 글이면 null → "방금 새로 넣은 글"(같은 묶음 안에서 바로 앞에 저장한 새 글 = 가장 큰 번호). 새 글 INSERT 바로 뒤에 넣어야 함
 */
export function postImagesStmts(env, postId, html, thumb, isPrivate, submitTok = '') {
  const keys = JSON.stringify(keysFor(html, thumb));
  const priv = isPrivate ? 1 : 0;
  if (postId == null) {
    // submitTok: 같은 글쓰기 화면에서 두 번 보낸 저장이면(새 글을 넣지 않았으면) 기록도 넣지 않음 → 가장 큰 번호의 글(먼저 저장된 글)의 기록을 덮어쓰지 않게
    return submitTok
      ? [env.DB.prepare(`INSERT OR REPLACE INTO post_images (key, post_id, is_private) SELECT value, (SELECT MAX(id) FROM posts), ? FROM json_each(?)
          WHERE NOT EXISTS (SELECT 1 FROM settings WHERE k = 'submit_tok' AND v = ?)`).bind(priv, keys, submitTok)]
      : [env.DB.prepare('INSERT OR REPLACE INTO post_images (key, post_id, is_private) SELECT value, (SELECT MAX(id) FROM posts), ? FROM json_each(?)').bind(priv, keys)];
  }
  return [
    env.DB.prepare('DELETE FROM post_images WHERE post_id = ?').bind(postId),
    env.DB.prepare('INSERT OR REPLACE INTO post_images (key, post_id, is_private) SELECT value, ?, ? FROM json_each(?)').bind(postId, priv, keys),
  ];
}

/** 설치(/install) 때 한 번 실행 */
export async function ensurePostImages(env) {
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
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

/**
 * 글이 아니라 사이트 꾸미기(첫 페이지 내용·프로필 페이지·파비콘·소설 표지)에 쓰는 사진이고, 그 화면이 방문자에게 보이는지
 *  - 프로필 사진: 프로필 페이지를 켜 둔 때만 (꺼 두면 그 페이지가 방문자에게 안 보이므로)
 *  - 소설 표지: 그 작품에 공개 회차가 하나라도 있을 때만 (회차가 모두 비공개면 작품도 방문자에게 안 보이므로)
 */
async function isSiteImage(env, key) {
  const path = '/uploads/' + key;
  const s = await env.DB.prepare(`SELECT 1 AS x FROM settings
      WHERE (k IN ('home_html', 'favicon')
        OR (k = 'profile_data' AND COALESCE((SELECT v FROM settings WHERE k = 'profile_enabled'), '1') = '1'))
      AND instr(v, ?) > 0 LIMIT 1`).bind(path).first();
  if (s) return true;
  return !!(await env.DB.prepare(`SELECT 1 AS x FROM series_info si WHERE cover = ? AND EXISTS
      (SELECT 1 FROM posts p WHERE p.category = si.category AND p.series = si.name AND p.is_private = 0) LIMIT 1`).bind(path).first());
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

// 글에 쓰인 이미지 기록(post_images): 비공개 글 사진 보호, 안 쓰는 사진 정리에 사용
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS post_images (key TEXT NOT NULL, post_id INTEGER NOT NULL, is_private INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (key, post_id))',
  'CREATE INDEX IF NOT EXISTS idx_post_images_post ON post_images (post_id)',
];

// 아직 저장 안 한 글쓰기·임시저장 중일 수 있어 정리 대상에서 뺌
export const CLEAN_MIN_AGE_DAYS = 3;

function extractKeys(html) {
  const keys = new Set();
  const re = /\/uploads\/(\d{4}\/\d{2}\/[\w-]+\.(?:jpg|png|gif|webp|avif))/gi;
  let m;
  while ((m = re.exec(String(html || '')))) {
    const k = m[1];
    keys.add(k);
    // 원본 사진의 목록용 썸네일도 기록 (나중에 첫 사진이 되면 쓰임)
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

// 글 저장과 같은 묶음에 넣음: 빠지면 비공개 글 사진이 공개되거나 정리에서 지워질 수 있음
// postId 가 null(새 글)이면 새 글 INSERT 바로 뒤에 넣어야 함 (MAX(id) 사용)
export function postImagesStmts(env, postId, html, thumb, isPrivate, guard = null) {
  const keys = JSON.stringify(keysFor(html, thumb));
  const priv = isPrivate ? 1 : 0;
  if (postId == null) {
    return [env.DB.prepare('INSERT OR REPLACE INTO post_images (key, post_id, is_private) SELECT value, (SELECT MAX(id) FROM posts), ? FROM json_each(?)')
      .bind(priv, keys)];
  }
  // guard: 이 조건이 참일 때만 바꿈 (글 고치기의 "먼저 수정됨" 확인과 같은 조건)
  const g = guard ? ` AND ${guard.sql}` : '';
  const ga = guard ? guard.args : [];
  return [
    env.DB.prepare(`DELETE FROM post_images WHERE post_id = ?${g}`).bind(postId, ...ga),
    env.DB.prepare(`INSERT OR REPLACE INTO post_images (key, post_id, is_private) SELECT value, ?, ? FROM json_each(?) WHERE 1${g}`)
      .bind(postId, priv, keys, ...ga),
  ];
}

export async function ensurePostImages(env) {
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
}

export const forgetPostImagesStmt = (env, postId) =>
  env.DB.prepare('DELETE FROM post_images WHERE post_id = ?').bind(postId);

// 'public' 누구나 / 'private' 관리자만 / 'unused' 아직 안 쓰임 (비공개 글 사진일 수 있음)
export async function imageVisibility(env, key) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n, MIN(is_private) AS p FROM post_images WHERE key = ?')
    .bind(key).first();
  if (r.n && r.p !== 1) return 'public';
  // 비공개 글에도 쓰였지만 사이트 꾸미기에도 쓰였다면 공개
  if (await isSiteImage(env, key)) return 'public';
  return r.n ? 'private' : 'unused';
}

// 사이트 꾸미기 사진이 든 설정 (공개 여부와 사진 정리가 함께 씀. 한쪽만 빠지면 방문자에게 안 보이거나 지워짐)
const SITE_IMAGE_KEYS = "'home_html', 'favicon', 'header_image', 'header_image_dark'";

// 사이트 꾸미기 사진이고 그 화면이 방문자에게 보이는지 (프로필 꺼짐·다크 모드용 헤더 꺼짐·표지 회차가 모두 비공개면 아님)
async function isSiteImage(env, key) {
  const path = '/uploads/' + key;
  const s = await env.DB.prepare(`SELECT 1 AS x FROM settings
      WHERE ((k IN (${SITE_IMAGE_KEYS})
        AND (k <> 'header_image_dark' OR (SELECT v FROM settings WHERE k = 'header_dark_on') = '1'))
        OR (k = 'profile_data' AND COALESCE((SELECT v FROM settings WHERE k = 'profile_enabled'), '1') = '1'))
      AND instr(v, ?) > 0 LIMIT 1`).bind(path).first();
  if (s) return true;
  return !!(await env.DB.prepare(`SELECT 1 AS x FROM series_info si WHERE cover = ? AND EXISTS
      (SELECT 1 FROM posts p WHERE p.category = si.category AND p.series = si.name AND p.is_private = 0) LIMIT 1`).bind(path).first());
}

// all: 넘기면 버킷의 모든 키를 담음 (미리보기 고르기용)
export async function findUnusedImages(env, all = null) {
  // 저장소 목록을 먼저 읽음: 쓰임 확인과 삭제 사이를 줄임 (그 사이 저장한 글의 사진을 놓치지 않게)
  const objects = [];
  let cursor;
  do {
    const page = await env.BUCKET.list({ cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);

  const used = new Set();
  const { results } = await env.DB.prepare('SELECT DISTINCT key FROM post_images').all();
  for (const r of results) used.add(r.key);
  const { results: site } = await env.DB.prepare(`SELECT v FROM settings WHERE k IN ('profile_data', ${SITE_IMAGE_KEYS})`).all();
  for (const r of site) for (const k of extractKeys(r.v)) used.add(k);
  const { results: covers } = await env.DB.prepare('SELECT cover FROM series_info WHERE cover IS NOT NULL').all();
  for (const r of covers) for (const k of extractKeys(r.cover)) used.add(k);

  const cutoff = Date.now() - CLEAN_MIN_AGE_DAYS * 86400e3;
  const unused = [];
  for (const o of objects) {
    if (all) all.add(o.key);
    if (!used.has(o.key) && new Date(o.uploaded).getTime() < cutoff) unused.push({ key: o.key, size: o.size });
  }
  return unused;
}

// 사진 한 장 = 업로드 한 번에 생긴 원본·_t·_m. 업로더가 만드는 이름만 다룸 (버킷의 다른 파일은 건드리지 않음)
const UPLOAD_KEY = /^\d{4}\/\d{2}\/\d{8}_[0-9a-f]{10}(?:_[tm]\.(?:webp|jpg)|\.(?:jpg|png|gif|webp|avif))$/;
const SIDE = /_[tm]\.\w+$/;
const bundleOf = (key) => key.replace(/(?:_[tm])?\.\w+$/, '');

// 원본이 쓰이거나 3일이 안 된 묶음은 빼고 이름순
export function unusedBundles(unused, all) {
  const size = new Map(unused.map((x) => [x.key, x.size]));
  const keysOf = new Map();
  for (const k of all) {
    if (!UPLOAD_KEY.test(k)) continue;
    const b = bundleOf(k);
    if (!keysOf.has(b)) keysOf.set(b, []);
    keysOf.get(b).push(k);
  }
  const out = [];
  for (const [name, keys] of keysOf) {
    const gone = keys.filter((k) => size.has(k));
    if (!gone.length || keys.some((k) => !SIDE.test(k) && !size.has(k))) continue;
    const pick = (re) => keys.find((k) => re.test(k));
    out.push({ name, keys: gone, size: gone.reduce((a, k) => a + size.get(k), 0), preview: pick(/_t\./) || pick(/_m\./) || keys[0] });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export async function deleteImages(env, keys) {
  for (let i = 0; i < keys.length; i += 1000) await env.BUCKET.delete(keys.slice(i, i + 1000));
}

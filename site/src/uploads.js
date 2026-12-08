// 사진 올리기(편집기 → R2)와 사진 내보내기(R2 → 브라우저, 비공개 글 사진은 관리자에게만)
import { loadSite, nowKst, randomHex } from './lib.js';
import { readSession, sessionSecret, csrfOk, baseHeaders, json, hasSessionCookie } from './security.js';
import { stripMetadata } from './strip.js';
import { imageVisibility } from './images.js';

// ---------- 이미지 업로드 ----------
function sniffImage(b) {
  const a = (s, e) => String.fromCharCode(...b.subarray(s, e));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['jpg', 'image/jpeg'];
  if (b[0] === 0x89 && a(1, 4) === 'PNG') return ['png', 'image/png'];
  if (a(0, 4) === 'GIF8') return ['gif', 'image/gif'];
  if (a(0, 4) === 'RIFF' && a(8, 12) === 'WEBP') return ['webp', 'image/webp'];
  if (a(4, 8) === 'ftyp' && /^avi[fs]$/.test(a(8, 12))) return ['avif', 'image/avif'];
  return null;
}

export async function uploadImage(c) {
  const fail = (msg, status = 400) => json({ error: msg }, status);
  if (!c.session.admin) return fail('로그인이 필요합니다.', 403);
  if (c.request.method !== 'POST') return fail('잘못된 요청', 405);
  if (!(await csrfOk(c.session, c.request.headers.get('X-CSRF-Token')))) return fail('보안 토큰이 만료되었습니다. 페이지를 새로고침하세요.');
  if (!c.env.BUCKET) return fail('R2 저장소가 연결되지 않았습니다. BUCKET 바인딩을 확인하세요.', 500);

  const maxMb = c.cfg.maxUploadMb;
  // formData() 는 통째로 메모리에 읽으므로 큰 파일은 먼저 거절 (한도 = 원본 + 사본 여유 7MB)
  const len = c.request.headers.get('Content-Length');
  if (len !== null && !(Number(len) <= (maxMb + 7) * 1024 * 1024))
    return fail(`이미지 1장은 최대 ${maxMb}MB까지 올릴 수 있습니다.`, 413);
  let form;
  try { form = await c.request.formData(); } catch { return fail('파일이 서버에 도착하지 않았습니다.'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail('파일이 없습니다.');
  if (file.size > maxMb * 1024 * 1024) return fail(`이미지 1장은 최대 ${maxMb}MB까지 올릴 수 있습니다.`);

  const raw = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(raw);
  if (!type) return fail('지원하지 않는 형식입니다. (jpg, png, gif, webp, avif)');
  const buf = stripMetadata(raw, type[0]);
  if (!buf) return fail('사진 속 위치 정보 등을 지울 수 없는 파일이라 올리지 않았습니다 (위치 정보가 든 AVIF, 또는 구조가 특이한 파일). 이미지 옵션을 "WebP 변환"으로 두고 올리거나(GIF 는 변환하지 않음), 다른 프로그램에서 JPEG·PNG 로 다시 저장한 뒤 올려 주세요.');

  const now = nowKst();
  const sub = now.slice(0, 4) + '/' + now.slice(5, 7);
  const name = now.slice(8, 10) + now.slice(11, 19).replace(/:/g, '') + '_' + randomHex(5);
  const key = `${sub}/${name}.${type[0]}`;
  const cache = { contentType: type[1], cacheControl: 'public, max-age=31536000, immutable' };
  await c.env.BUCKET.put(key, buf, { httpMetadata: cache });

  let thumb = null;
  const t = form.get('thumb');
  if (t && typeof t !== 'string' && t.size > 0 && t.size < 2 * 1024 * 1024) {
    const tr = new Uint8Array(await t.arrayBuffer());
    const tt = sniffImage(tr);
    // 직접 보낸 파일일 수도 있어 같은 제거를 거침
    const tb = tt && stripMetadata(tr, tt[0]);
    if (tb && (tt[0] === 'webp' || tt[0] === 'jpg')) {
      const tkey = `${sub}/${name}_t.${tt[0]}`;
      await c.env.BUCKET.put(tkey, tb, { httpMetadata: { ...cache, contentType: tt[1] } });
      thumb = '/uploads/' + tkey;
    }
  }

  let mid = null;
  const midWidth = parseInt(form.get('mid_width'), 10) || 0;
  const mf = form.get('mid');
  if (mf && typeof mf !== 'string' && mf.size > 0 && mf.size < 4 * 1024 * 1024 && midWidth > 0 && midWidth <= 4000) {
    const mr = new Uint8Array(await mf.arrayBuffer());
    const mt = sniffImage(mr);
    const mb = mt && stripMetadata(mr, mt[0]);
    if (mb && (mt[0] === 'webp' || mt[0] === 'jpg')) {
      const mkey = `${sub}/${name}_m.${mt[0]}`;
      await c.env.BUCKET.put(mkey, mb, { httpMetadata: { ...cache, contentType: mt[1] } });
      mid = '/uploads/' + mkey;
    }
  }

  const width = parseInt(form.get('width'), 10) || null;
  const height = parseInt(form.get('height'), 10) || null;
  return json({ location: '/uploads/' + key, width, height, thumb, mid, midWidth: mid ? midWidth : null });
}

// ---------- 이미지 제공 ----------
const PUBLIC_BROWSER = 'public, max-age=31536000, immutable';
const EDGE_TTL = 3600;

export async function serveUpload(c, path) {
  let key = '';
  try { key = decodeURIComponent(path.slice('/uploads/'.length)); } catch { }
  if (!/^\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/.test(key) || !c.env.BUCKET) {
    return new Response('Not found', { status: 404, headers: baseHeaders() });
  }
  if (c.request.method !== 'GET' && c.request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: baseHeaders({ Allow: 'GET, HEAD' }) });
  }
  const edge = typeof caches !== 'undefined' ? caches.default : null;
  const edgeKey = `${c.url.origin}/uploads/${key}`;
  const useEdge = edge && c.request.method === 'GET' && !c.request.headers.has('Range');
  if (useEdge) {
    const hit = await edge.match(edgeKey).catch(() => null);
    if (hit) {
      const hh = new Headers(hit.headers);
      hh.set('Cache-Control', PUBLIC_BROWSER);
      hh.set('X-Site-Cache', 'hit');
      const inm = c.request.headers.get('If-None-Match');
      if (inm && hh.get('ETag') && inm.split(',').map((x) => x.trim()).includes(hh.get('ETag')))
        return new Response(null, { status: 304, headers: hh });
      return new Response(hit.body, { headers: hh });
    }
  }
  const vis = await imageVisibility(c.env, key);
  if (vis !== 'public') {
    if (!hasSessionCookie(c.request))
      return new Response('Not found', { status: 404, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
    const site = await loadSite(c.env);
    const session = await readSession(c.request, sessionSecret(site));
    if (!session.admin)
      return new Response('Not found', { status: 404, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
  }
  // 형식이 틀린 조건 머리글은 R2 가 오류를 내므로 그때는 조건 없이 다시 읽음
  let obj;
  try { obj = await c.env.BUCKET.get(key, { onlyIf: c.request.headers }); } catch { obj = await c.env.BUCKET.get(key); }
  if (obj === null) return new Response('Not found', { status: 404, headers: baseHeaders() });

  const headers = new Headers(baseHeaders());
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // 서버 보관본은 검사 없이 나가므로 1시간만 (비공개로 바꾼 것이 늦어도 1시간 뒤 반영)
  if (vis === 'public') {
    headers.set('Cache-Control', PUBLIC_BROWSER);
  } else {
    // 공용 PC 등에 비공개 사진이 남지 않게
    headers.set('Cache-Control', 'private, no-store');
  }
  headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  if (!('body' in obj) || !obj.body) {
    const notModified = c.request.headers.has('If-None-Match') || c.request.headers.has('If-Modified-Since');
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }
  if (c.request.method === 'HEAD') {
    obj.body.cancel().catch(() => {});
    return new Response(null, { headers });
  }
  if (vis === 'public' && useEdge) {
    const [toVisitor, toEdge] = obj.body.tee();
    const eh = new Headers(headers);
    eh.set('Cache-Control', `public, max-age=${EDGE_TTL}`);
    const put = edge.put(edgeKey, new Response(toEdge, { headers: eh })).catch((e) => console.error(e && e.stack || e));
    if (c.ctx && c.ctx.waitUntil) c.ctx.waitUntil(put);
    headers.set('X-Site-Cache', 'miss');
    return new Response(toVisitor, { headers });
  }
  return new Response(obj.body, { headers });
}

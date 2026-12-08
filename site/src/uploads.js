// 사진 올리기(편집기 → R2)와 사진 내보내기(R2 → 브라우저, 비공개 글 사진은 관리자에게만)
import { loadSite, nowKst, randomHex } from './lib.js';
import { readSession, sessionSecret, csrfOk, baseHeaders, json, hasSessionCookie } from './security.js';
import { stripMetadata } from './strip.js';
import { imageVisibility } from './images.js';

// ---------- 이미지 업로드 (1회 요청 = 1장 + 썸네일) ----------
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
  // 양식 전체 크기를 먼저 확인: formData() 는 보낸 것을 통째로 메모리에 읽으므로, 아주 큰 파일은 읽기 전에 거절 (Workers 메모리 128MB)
  //  한도 = 원본 최대 + 썸네일·중간 크기 사본 + 여유 (7MB). 크기 머리글이 없으면(드묾) 아래 file.size 검사로
  const len = c.request.headers.get('Content-Length');
  if (len !== null && !(Number(len) <= (maxMb + 7) * 1024 * 1024)) return fail(`이미지 1장은 최대 ${maxMb}MB까지 올릴 수 있습니다.`, 413);
  let form;
  try { form = await c.request.formData(); } catch { return fail('파일이 서버에 도착하지 않았습니다.'); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return fail('파일이 없습니다.');
  if (file.size > maxMb * 1024 * 1024) return fail(`이미지 1장은 최대 ${maxMb}MB까지 올릴 수 있습니다.`);

  const raw = new Uint8Array(await file.arrayBuffer());
  const type = sniffImage(raw);
  if (!type) return fail('지원하지 않는 형식입니다. (jpg, png, gif, webp, avif)');
  // 사진 속 위치(GPS) 등 개인정보 메타데이터 제거 ("원본 그대로"로 올려도 적용)
  const buf = stripMetadata(raw, type[0]);
  // 파일 구조를 읽지 못했는데 위치 정보 같은 메타데이터가 들어 있을 수 있으면 저장하지 않음
  if (!buf) return fail('사진 속 위치 정보 등을 지울 수 없는 파일이라 올리지 않았습니다 (위치 정보가 든 AVIF, 또는 구조가 특이한 파일). 이미지 옵션을 "WebP 변환"으로 두고 올리거나(GIF 는 변환하지 않음), 다른 프로그램에서 JPEG·PNG 로 다시 저장한 뒤 올려 주세요.');

  const now = nowKst(); // 'YYYY-MM-DD HH:MM:SS'
  const sub = now.slice(0, 4) + '/' + now.slice(5, 7);
  const name = now.slice(8, 10) + now.slice(11, 19).replace(/:/g, '') + '_' + randomHex(5);
  const key = `${sub}/${name}.${type[0]}`;
  const cache = { contentType: type[1], cacheControl: 'public, max-age=31536000, immutable' };
  await c.env.BUCKET.put(key, buf, { httpMetadata: cache });

  // 브라우저가 만든 목록용 썸네일 (WebP/JPEG만 허용)
  let thumb = null;
  const t = form.get('thumb');
  if (t && typeof t !== 'string' && t.size > 0 && t.size < 2 * 1024 * 1024) {
    const tr = new Uint8Array(await t.arrayBuffer());
    const tt = sniffImage(tr);
    // 브라우저가 새로 그린 그림이라 보통 메타데이터가 없지만, 직접 보낸 파일일 수도 있으므로 같은 제거를 거침
    const tb = tt && stripMetadata(tr, tt[0]);
    if (tb && (tt[0] === 'webp' || tt[0] === 'jpg')) {
      const tkey = `${sub}/${name}_t.${tt[0]}`;
      await c.env.BUCKET.put(tkey, tb, { httpMetadata: { ...cache, contentType: tt[1] } });
      thumb = '/uploads/' + tkey;
    }
  }

  // 휴대폰용 중간 크기 (WebP/JPEG만, 본문 srcset 용). 원본과 같은 이름 + _m
  let mid = null;
  const midWidth = parseInt(form.get('mid_width'), 10) || 0;
  const mf = form.get('mid');
  if (mf && typeof mf !== 'string' && mf.size > 0 && mf.size < 4 * 1024 * 1024 && midWidth > 0 && midWidth <= 4000) {
    const mr = new Uint8Array(await mf.arrayBuffer());
    const mt = sniffImage(mr);
    const mb = mt && stripMetadata(mr, mt[0]); // 썸네일과 같은 이유로 메타데이터 제거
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

// ---------- 이미지 제공 (R2 → 브라우저) ----------
const PUBLIC_BROWSER = 'public, max-age=31536000, immutable'; // 공개 사진: 방문자 브라우저에 1년 (주소에 올린 시각·무작위 값이 들어 있어 내용이 바뀌지 않음)
const EDGE_TTL = 3600; // 공개 사진: Cloudflare 서버(Cache API)에 1시간

export async function serveUpload(c, path) {
  let key = '';
  try { key = decodeURIComponent(path.slice('/uploads/'.length)); } catch { /* 깨진 주소 → 아래에서 404 */ }
  if (!/^\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/.test(key) || !c.env.BUCKET) {
    return new Response('Not found', { status: 404, headers: baseHeaders() });
  }
  if (c.request.method !== 'GET' && c.request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: baseHeaders({ Allow: 'GET, HEAD' }) });
  }
  // 공개 사진은 Cloudflare 서버(이 데이터센터)에 1시간 보관해 둔 것을 먼저 찾음 → 있으면 DB 확인·R2 읽기 없이 바로 내보냄
  // (보관하는 건 공개 사진뿐이라, 보관본이 있다는 건 1시간 안에 공개 사진이었다는 뜻)
  const edge = typeof caches !== 'undefined' ? caches.default : null;
  const edgeKey = `${c.url.origin}/uploads/${key}`;
  const useEdge = edge && c.request.method === 'GET' && !c.request.headers.has('Range');
  if (useEdge) {
    const hit = await edge.match(edgeKey).catch(() => null);
    if (hit) {
      const hh = new Headers(hit.headers);
      hh.set('Cache-Control', PUBLIC_BROWSER); // 브라우저에는 원래대로 1년
      hh.set('X-Site-Cache', 'hit');
      const inm = c.request.headers.get('If-None-Match');
      if (inm && hh.get('ETag') && inm.split(',').map((x) => x.trim()).includes(hh.get('ETag'))) return new Response(null, { status: 304, headers: hh });
      return new Response(hit.body, { headers: hh });
    }
  }
  // 비공개 글에만 쓰인 사진·어디에도 안 쓰인 사진은 관리자에게만 보여줌 (방문자가 주소를 알아도 열리지 않음)
  // vis: 'private'(비공개 글에만 쓰임) / 'public'(누구나 보는 사진) / 'unused'(아직 어디에도 안 쓰임 — 비공개 글을 쓰는 중이거나,
  //      비공개 글을 지웠거나 그 글에서 뺀 사진일 수 있음)
  const vis = await imageVisibility(c.env, key);
  if (vis !== 'public') {
    // 로그인 쿠키가 아예 없으면 관리자일 리 없음 → 사이트 설정을 읽지 않고 바로 거절 (주소를 지어내 반복 요청해도 DB 를 덜 읽게)
    if (!hasSessionCookie(c.request)) return new Response('Not found', { status: 404, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
    const site = await loadSite(c.env);
    const session = await readSession(c.request, sessionSecret(site));
    if (!session.admin) return new Response('Not found', { status: 404, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
  }
  // 조건부 요청(If-None-Match 등)은 R2 가 처리. 머리글이 형식에 맞지 않으면 R2 가 오류를 내므로(→ 서버 오류 기록이 쌓임), 그때는 조건 없이 다시 읽음
  let obj;
  try { obj = await c.env.BUCKET.get(key, { onlyIf: c.request.headers }); } catch { obj = await c.env.BUCKET.get(key); }
  if (obj === null) return new Response('Not found', { status: 404, headers: baseHeaders() });

  const headers = new Headers(baseHeaders());
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // 공개 사진: 방문자 브라우저에는 1년 보관, Cloudflare 서버에는 1시간만 (아래 edge.put)
  //   → 서버 보관본은 우리 검사를 거치지 않고 나가므로, 글을 비공개로 바꿔도 늦어도 1시간 뒤부터는 다시 검사를 거치게 짧게 둠
  // 비공개 글 사진·아직 안 쓰인 사진(비공개 글을 쓰는 중일 수 있음): 보는 사람 브라우저에만 잠깐, 서버에는 보관하지 않음
  if (vis === 'public') {
    headers.set('Cache-Control', PUBLIC_BROWSER);
  } else {
    // no-store: 브라우저에 보관하지 않음 → 로그아웃한 뒤 같은 브라우저(공용 PC 등)에 비공개 사진 파일이 남지 않게
    headers.set('Cache-Control', 'private, no-store');
  }
  headers.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  if (!('body' in obj) || !obj.body) {
    // 조건이 맞지 않아 본문이 없음: "바뀌지 않음"(If-None-Match·If-Modified-Since) → 304, 그 밖(If-Match 등)은 412
    const notModified = c.request.headers.has('If-None-Match') || c.request.headers.has('If-Modified-Since');
    return new Response(null, { status: notModified ? 304 : 412, headers });
  }
  if (c.request.method === 'HEAD') {
    obj.body.cancel().catch(() => {}); // 머리글만 보내므로 R2 에서 열어 둔 본문은 닫음 (안 닫으면 다 읽힐 때까지 붙잡고 있음)
    return new Response(null, { headers });
  }
  if (vis === 'public' && useEdge) {
    // 한 번 읽은 내용을 둘로 나눠 하나는 방문자에게, 하나는 Cloudflare 서버 보관용으로 (응답을 기다리게 하지 않음)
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

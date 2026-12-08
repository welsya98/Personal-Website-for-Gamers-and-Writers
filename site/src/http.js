// 응답 도우미 (화면 파일들이 함께 씀): HTML 응답·주소 이동·로그인/보안 토큰 확인
import { baseHeaders, csrfOk, pageCsp } from './security.js';
import { layout } from './layout.js';

// ---------- 응답 도우미 ----------
export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function htmlResponse(c, body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: baseHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      // 관리자 화면은 절대 캐시하지 않음
      'Cache-Control': c.session.admin ? 'no-store' : 'no-cache',
      'Content-Security-Policy': pageCsp(c.nonce),
      ...headers,
    }),
  });
}

export function redirect(location, headers = {}) {
  return new Response(null, { status: 303, headers: baseHeaders({ Location: location, 'Cache-Control': 'no-store', ...headers }) });
}

export function isSecure(request) {
  return new URL(request.url).protocol === 'https:';
}

/**
 * 로그인·로그아웃 후 돌아갈 주소: 이 사이트 안의 주소(/로 시작)만 허용.
 * '//다른사이트', '/\다른사이트' 뿐 아니라 탭·줄바꿈 같은 보이지 않는 문자도 거부함
 * (브라우저는 주소 속 탭·줄바꿈을 지워 버려서 '/<탭>/다른사이트' 가 '//다른사이트' 로 바뀌어 다른 사이트로 넘어감)
 */
export function safeNext(n) {
  return typeof n === 'string' && /^\/(?![/\\])[^\x00-\x1f\x7f]*$/.test(n) ? n : '/';
}

export function requireAdmin(c) {
  if (!c.session.admin) {
    throw Object.assign(new HttpError(302, ''), { location: '/login?next=' + encodeURIComponent(c.url.pathname + c.url.search) });
  }
}

/** 보낸 양식 읽기. 양식이 아닌 요청(형식이 잘못된 요청 등)은 "잘못된 요청"으로 끝냄 → 서버 오류로 기록되지 않음 */
export async function readForm(c) {
  // 방문자(댓글·로그인·설치)가 보내는 양식은 작음 → 64KB 까지만 읽음 (아주 큰 요청으로 메모리 한도를 넘기지 못하게).
  // 크기 머리글(Content-Length)이 없는 요청도 있으므로, 실제로 읽으면서 셈
  if (!c.session.admin) {
    const LIMIT = 64 * 1024;
    const len = c.request.headers.get('Content-Length');
    if (len !== null && !(Number(len) <= LIMIT)) throw new HttpError(413, '보낸 내용이 너무 큽니다.');
    const chunks = [];
    let size = 0;
    if (c.request.body) {
      const reader = c.request.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > LIMIT) { reader.cancel().catch(() => {}); throw new HttpError(413, '보낸 내용이 너무 큽니다.'); }
        chunks.push(value);
      }
    }
    const ct = c.request.headers.get('Content-Type') || '';
    try { return await new Response(new Blob(chunks), { headers: { 'Content-Type': ct } }).formData(); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
  }
  try { return await c.request.formData(); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
}

export async function requireCsrf(c, token) {
  if (!(await csrfOk(c.session, token))) throw new HttpError(400, '잘못된 요청입니다. 페이지를 새로고침한 뒤 다시 시도하세요.');
}

export function page(c, opts, body, status = 200) {
  return htmlResponse(c, layout(c, opts, body), status);
}

export function notFound(c) {
  return page(c, { title: '찾을 수 없습니다' },
    '<p class="empty">찾는 글이나 페이지가 없습니다. (비공개 글일 수도 있습니다) <a href="/list">목록으로</a></p>', 404);
}

// 응답 도우미: HTML 응답·주소 이동·로그인/보안 토큰 확인
import { baseHeaders, csrfOk, pageCsp } from './security.js';
import { layout } from './layout.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function htmlResponse(c, body, status = 200, headers = {}) {
  return new Response(body, {
    status,
    headers: baseHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': c.session.admin ? 'no-store' : 'no-cache',
      'Content-Security-Policy': pageCsp(c.nonce),
      ...headers,
    }),
  });
}

export function redirect(location, headers = {}) {
  return new Response(null, {
    status: 303,
    headers: baseHeaders({ Location: location, 'Cache-Control': 'no-store', ...headers }),
  });
}

export function isSecure(request) {
  return new URL(request.url).protocol === 'https:';
}

// 이 사이트 안의 주소만: 제어문자도 거부 (브라우저가 탭·줄바꿈을 지워 '/<탭>/x' 가 '//x' 로 바뀜)
export function safeNext(n) {
  return typeof n === 'string' && /^\/(?![/\\])[^\x00-\x1f\x7f]*$/.test(n) ? n : '/';
}

export function requireAdmin(c) {
  if (!c.session.admin) {
    throw Object.assign(new HttpError(302, ''), {
      location: '/login?next=' + encodeURIComponent(c.url.pathname + c.url.search),
    });
  }
}

export async function readForm(c) {
  // 방문자 양식은 64KB 까지만 (Content-Length 가 없을 수 있어 읽으면서 셈)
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
        if (size > LIMIT) {
          reader.cancel().catch(() => {});
          throw new HttpError(413, '보낸 내용이 너무 큽니다.');
        }
        chunks.push(value);
      }
    }
    const ct = c.request.headers.get('Content-Type') || '';
    try {
      return await new Response(new Blob(chunks), { headers: { 'Content-Type': ct } }).formData();
    } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
  }
  try { return await c.request.formData(); } catch { throw new HttpError(400, '잘못된 요청입니다.'); }
}

export async function requireCsrf(c, token) {
  if (!(await csrfOk(c.session, token))) throw new HttpError(400, '화면을 연 지 오래되었거나 로그인 상태가 바뀌어 저장하지 못했습니다. 뒤로 가기로 돌아가 페이지를 새로고침한 뒤 다시 시도해 주세요. 글쓰기·설정 화면에서 쓰던 내용은 새로고침 시 되살아납니다.');
}

export function page(c, opts, body, status = 200) {
  return htmlResponse(c, layout(c, opts, body), status);
}

export function notFound(c) {
  return page(c, { title: '찾을 수 없습니다' },
    '<p class="empty">찾는 글이나 페이지가 없습니다. (비공개 글일 수도 있습니다) <a href="/list">목록으로</a></p>', 404);
}

// Cloudflare Workers 진입점: 정적 파일(public/ — CSS·JS·글꼴·편집기)은 Workers 가 서버 코드를 거치지 않고 바로 내보내고,
// 그 밖의 요청(화면·저장·업로드·사진 등)만 여기로 와서 src/app.js 가 처리함
import { handle } from './app.js';

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
};

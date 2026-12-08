// Cloudflare Workers 진입점 (정적 파일은 public/ 에서 바로 나가고, 나머지 요청만 여기로 옴)
import { handle } from './app.js';

export default {
  fetch: (request, env, ctx) => handle(request, env, ctx),
};

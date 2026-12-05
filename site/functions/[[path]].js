// 모든 요청을 src/app.js 로 넘김 (/assets/* 는 public/_routes.json 에서 정적 파일로 제외)
import { handle } from '../src/app.js';

export const onRequest = (ctx) => handle(ctx.request, ctx.env);

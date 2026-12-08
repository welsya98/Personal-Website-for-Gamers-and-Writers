import { THUMB_WIDTH, ASSET_VER } from './config.js';
import { h } from './lib.js';

// 글쓰기 편집기 TinyMCE 6.8.4 (MIT). 외부 CDN 대신 사이트 안(public/vendor/tinymce)에 둔 사본을 씀
// → CDN 이 해킹돼도 관리자 화면에서 남의 스크립트가 돌지 않음. 필요한 플러그인·스킨만 복사해 둠
// 주소 끝의 ?v= 는 TinyMCE 버전: 사본을 새 버전으로 바꾸면 이 숫자도 바꿔야 브라우저가 예전 파일(30일 보관)을 버리고 새로 받음
const TINYMCE = '/vendor/tinymce/tinymce.min.js?v=6.8.4';

export const MAX_CONTENT_BYTES = 1_900_000; // D1 한 칸 최대 2MB

export const byteLen = (s) => new TextEncoder().encode(String(s)).length;

export const TOO_LONG_MSG = '본문이 너무 깁니다 (최대 약 1.9MB). 본문에 직접 붙여넣은 이미지(data:)가 있다면 지우고 업로드 버튼으로 다시 넣어주세요.';

/** 본문에 편집기의 "명조(Noto Serif KR)" 글꼴을 쓴 곳이 있는지 → 있을 때만 그 글꼴을 불러옴 */
export const usesSerif = (html) => /Noto Serif KR/i.test(String(html));

// ---------- 에디터 (글쓰기·첫 페이지 편집 공통) ----------
export function editorScripts() {
  return `<script src="${TINYMCE}"></script>\n<script src="/assets/editor.js?v=${ASSET_VER}"></script>`;
}

export function editorBlock(content) {
  return `<div class="editor-tabs" role="tablist">
    <button type="button" class="on" data-mode="visual" role="tab">기본 편집</button>
    <button type="button" data-mode="html" role="tab">HTML</button>
    <span class="tab-help">사진은 끌어다 놓거나 붙여넣기, 또는 <b>사진 여러 장</b> 버튼</span>
  </div>
  <div class="editor-wrap">
    <!-- 내용은 처음엔 이 칸(name=content)으로 보냄 → 편집기(TinyMCE)를 못 불러와도 이 칸에 쓴 HTML 이 그대로 저장됨.
         편집기가 뜨면 editor.js 가 보내는 칸을 위의 content-field 로 바꿈 -->
    <textarea id="editor-area" name="content">${h(content)}</textarea>
    <textarea id="html-source" class="html-source" spellcheck="false" hidden aria-label="HTML 소스"></textarea>
  </div>`;
}

export const IMG_MODE_SELECT = `<label title="큰 스크린샷을 업로드 전에 브라우저에서 변환합니다">이미지
        <select id="img-mode">
          <option value="webp">WebP 변환 (해상도 유지·권장)</option>
          <option value="2560">WebP · 최대 가로 2560px</option>
          <option value="1920">WebP · 최대 가로 1920px</option>
          <option value="original">원본 그대로</option>
        </select>
      </label>`;

export function editorFormAttrs(c, draftKey) {
  return `data-csrf="${h(c.csrf)}"
      data-upload="/upload"
      data-maxmb="${c.cfg.maxUploadMb}"
      data-thumb="${THUMB_WIDTH}"
      data-draft-key="${h(draftKey)}"
      data-content-css="/assets/entry.css?v=${ASSET_VER}"`;
}

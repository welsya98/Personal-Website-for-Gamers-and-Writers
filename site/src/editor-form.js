// 글쓰기 편집기 화면 조각 (글쓰기·첫 페이지 편집 공통)
import { THUMB_WIDTH, ASSET_VER } from './config.js';
import { h } from './lib.js';

// CDN 대신 사이트 안 사본 (CDN 해킹 대비). 버전을 바꾸면 ?v= 도 바꿔야 캐시가 갱신됨
const TINYMCE = '/vendor/tinymce/tinymce.min.js?v=6.8.4';
const TINYMCE_KO = '/vendor/tinymce/langs/ko_KR.js?v=6.8.4';

export const MAX_CONTENT_BYTES = 1_900_000; // D1 한 줄 최대 2MB

export const byteLen = (s) => new TextEncoder().encode(String(s)).length;

export const TOO_LONG_MSG = '본문이 너무 깁니다(최대 한도 약 1.9MB). 본문에 붙여넣은 이미지가 있다면 지우고, 업로드 버튼으로 넣어 주세요.';

export const usesSerif = (html) => /Noto Serif KR/i.test(String(html));

export function editorScripts() {
  return `<script src="${TINYMCE}"></script>\n<script src="${TINYMCE_KO}"></script>\n<script src="/assets/editor.js?v=${ASSET_VER}"></script>`;
}

export function editorBlock(content) {
  return `<div class="editor-tabs" role="tablist">
    <button type="button" class="on" data-mode="visual" role="tab">기본 편집</button>
    <button type="button" data-mode="html" role="tab">HTML</button>
    <span class="tab-help">이미지 첨부: 파일을 끌어다 놓거나 붙여넣기, <b>이미지 업로드</b> 버튼</span>
  </div>
  <div class="editor-wrap">
    <!-- 내용은 처음엔 이 칸(name=content)으로 보냄 → 편집기(TinyMCE)를 못 불러와도 이 칸에 쓴 HTML 이 그대로 저장됨.
         편집기가 뜨면 editor.js 가 보내는 칸을 위의 content-field 로 바꿈 -->
    <textarea id="editor-area" name="content">${h(content)}</textarea>
    <textarea id="html-source" class="html-source" spellcheck="false" hidden aria-label="HTML 소스"></textarea>
  </div>`;
}

export const IMG_MODE_SELECT = `<label title="큰 이미지를 업로드 전 브라우저에서 변환합니다.">이미지
        <select id="img-mode">
          <option value="webp">WebP 변환(권장)</option>
          <option value="2560">WebP · 최대 가로 2560px</option>
          <option value="1920">WebP · 최대 가로 1920px</option>
          <option value="original">원본</option>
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

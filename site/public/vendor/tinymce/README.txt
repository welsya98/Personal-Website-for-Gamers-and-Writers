TinyMCE 6.8.4 (MIT 라이선스, license.txt 참고)

글쓰기 편집기. 외부 CDN 대신 사이트 안에서 바로 불러오려고 필요한 파일만 복사해 둔 것.
- tinymce.min.js, models/dom, themes/silver, icons/default
- skins/ui/oxide, skins/ui/oxide-dark (skin.min.css, content.min.css 만)
- plugins/: autoresize autosave code link lists advlist image media table charmap
            wordcount fullscreen searchreplace quickbars accordion
- langs/ko_KR.js: 한국어 언어 팩 (TinyMCE 6용, npm tinymce-i18n 의 langs6). 고치지 말고, 바꿀 문구는 editor.js 의 addI18n 에 적음

editor.js 의 plugins 목록에 새 플러그인을 추가하면, 그 플러그인 폴더(plugin.min.js)도
npm 의 tinymce@6.8.4 패키지에서 여기로 복사해야 함.

TinyMCE 6.8.3 (MIT 라이선스, license.txt 참고)

글쓰기 편집기. 외부 CDN 대신 사이트 안에서 바로 불러오려고 필요한 파일만 복사해 둔 것.
- tinymce.min.js, models/dom, themes/silver, icons/default
- skins/ui/oxide, skins/ui/oxide-dark, skins/content/default, skins/content/dark
- plugins/: autoresize autosave code link lists advlist image media table charmap
            wordcount fullscreen searchreplace quickbars accordion

editor.js 의 plugins 목록에 새 플러그인을 추가하면, 그 플러그인 폴더(plugin.min.js)도
npm 의 tinymce@6.8.3 패키지에서 여기로 복사해야 함.

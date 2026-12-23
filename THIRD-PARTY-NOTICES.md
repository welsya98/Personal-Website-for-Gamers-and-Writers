# 함께 쓰는 다른 사람의 저작물

이 프로젝트의 코드는 `LICENSE`(MIT)를 따릅니다. 아래 항목은 각자의 라이선스를 따릅니다.

| 이름 | 쓰는 곳 | 라이선스 | 포함 방식 |
|---|---|---|---|
| [TinyMCE 6.8.4](https://www.tiny.cloud/) | 글쓰기 에디터 | MIT | `site/public/vendor/tinymce/` 에 파일 포함 (사이트 안에서 불러옴), 라이선스 전문은 [`site/public/vendor/tinymce/license.txt`](site/public/vendor/tinymce/license.txt) |
| [TinyMCE 한국어 언어 팩](https://www.tiny.cloud/get-tiny/language-packages/) (TinyMCE 6용, 커뮤니티 번역) | 글쓰기 에디터의 메뉴·안내 문구 | MIT (함께 배포되는 TinyMCE 6과 같은 조건) | `site/public/vendor/tinymce/langs/ko_KR.js` 에 원본 그대로 포함 (npm [`tinymce-i18n`](https://www.npmjs.com/package/tinymce-i18n)의 `langs6/ko_KR.js`와 같은 파일), 라이선스 전문은 위 TinyMCE와 같음 |
| 마루부리 (네이버) | 사이트·에디터 기본 글꼴, 사이트 이름 글꼴 선택지 | SIL Open Font License 1.1 — © NAVER Corporation | `site/public/assets/fonts/` 에 파일 포함, 라이선스 전문은 [`site/public/assets/fonts/OFL.txt`](site/public/assets/fonts/OFL.txt) |
| [Pretendard](https://github.com/orioncactus/pretendard) | 사이트 이름(기본)·에디터의 고딕 글꼴 | SIL Open Font License 1.1 | CDN(jsDelivr)에서 불러옴 |
| 나눔손글씨 5종 (네이버) — 느릿느릿체·배은혜체·손편지체·암스테르담·행복한 도비 | 사이트 이름 글꼴 선택지 | SIL Open Font License 1.1 — © NAVER Corporation | `site/public/assets/fonts/nanum/` 에 파일 포함 (64글자씩 나눈 웹폰트. 나눈 것도 OFL 의 '고친 판'이라 예약 글꼴 이름 'Nanum' 대신 글꼴 내부 이름을 `SiteHand …` 로 바꿈), 라이선스 전문은 [`site/public/assets/fonts/nanum/LICENSE.txt`](site/public/assets/fonts/nanum/LICENSE.txt) |
| [Noto Serif KR](https://fonts.google.com/noto/specimen/Noto+Serif+KR) | 에디터의 명조 글꼴 | SIL Open Font License 1.1 | Google Fonts에서 불러옴 |
| [Feather Icons](https://feathericons.com/) | 메뉴의 톱니바퀴(설정)·달(다크 모드) 아이콘 | MIT — © Cole Bemis | 아이콘 모양을 `site/src/layout.js` 안에 SVG로 직접 넣음, 라이선스 전문은 아래 [아이콘 라이선스 전문](#아이콘-라이선스-전문) |
| [Lucide](https://lucide.dev/) | 메뉴의 연필(글쓰기)·문(로그아웃) 아이콘 | ISC — © Lucide Icons and Contributors | 아이콘 모양을 `site/src/layout.js` 안에 SVG로 직접 넣음, 라이선스 전문은 아래 [아이콘 라이선스 전문](#아이콘-라이선스-전문) |

## 알아 두면 좋은 점
- **마루부리 글꼴 파일**은 네이버가 배포한 원본 OTF를 웹용 WOFF2 형식으로만 바꾼 것입니다(글자 모양·글꼴 이름은 그대로). 글꼴 이름 `MaruBuri`는 네이버의 예약 글꼴 이름(Reserved Font Name)이므로, 글꼴 파일 자체를 고쳐 다시 나눠 줄 때는 다른 이름을 붙여야 합니다.
- **TinyMCE는 6 버전을 씁니다.** 7 버전부터는 라이선스가 GPL(또는 유료)로 바뀌었기 때문입니다. 대신 6 버전은 공식 지원이 끝나 앞으로 보안 업데이트가 나오지 않습니다. 이 사이트는 관리자 1명만 에디터를 쓰는 구조라 위험은 낮지만, 알고 쓰시길 권합니다.

## 아이콘 라이선스 전문
아이콘은 별도 파일 없이 코드 안에 들어 있으므로, 두 라이선스가 요구하는 저작권 표시와 허가 문구를 여기에 그대로 싣습니다.

### Feather Icons (MIT)
```
The MIT License (MIT)

Copyright (c) 2013-2023 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Lucide (ISC)
```
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

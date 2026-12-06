# 글러+겜덕후를 위한 개인 홈페이지
일기, 게임 플레이 기록, 웹소설 연재를 한곳에 모아 두는 개인 사이트로, Cloudflare의 무료 서비스(Workers · D1 · R2) 위에서 돌아가 **서버비와 호스팅비가 들지 않습니다.**
<br>한 번 설치하면 새 버전이 나올 때마다 **관리자 페이지의 버튼 하나로 업데이트**할 수 있습니다.

<br>

## 설치 방법
1. [최신 릴리스](https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/releases/latest) 페이지 아래쪽 **Assets**에서 `Source code (zip)`을 받아 압축을 풉니다.
2. 압축을 푼 폴더 안의 `site` 폴더가 설치 폴더입니다.
3. [초보자용 설치 가이드](https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/blob/main/README_SIMPLE.md)의 3번 항목을 따라하면 됩니다. 개발 경험이 없어도 명령어를 복사해서 붙여넣기만 하면 되고, 처음 설치에는 30분~1시간 정도 걸립니다.
   - 내 도메인 연결·설정 변경·백업 방법은 [상세 설치 가이드](https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/blob/main/README_EXPERT.md)를 보세요.

<br>

## 주요 기능
- **첫 페이지 꾸미기** — 웹에디터로 첫 페이지를 자유롭게 구성
- **프로필 페이지** — 프로필 사진·닉네임·자기소개·취향표·키워드·기록을 정해진 틀로 작성
- **글쓰기** — 사진·표·접기·링크·유튜브 영상·자동 임시 저장·비공개 글
- **카테고리별 화면** — 블로그형 목록 / 게임 정보(게임명·플랫폼·플레이 시간·별점) / 소설 연재(작품 목록 → 목차 → 회차 읽기·글자 수 계산)
- **댓글** — 비밀 댓글, 관리자 답글, 새 댓글 알림
- **꾸미기와 관리** — 사이트명, 파비콘, 화면 모서리 배경 장식, 포인트 색상, 다크 모드, 안 쓰는 사진 정리
- **원버튼 업데이트** — 관리자 페이지에서 새 버전 확인·설치, 문제가 있으면 직전 버전으로 되돌리기

<br>

## 보안
- 비밀번호 해시(PBKDF2), 서명된 로그인 쿠키, 로그인 시도 제한, 관리자 동작 보안 토큰(CSRF)
- 사이트가 넣은 스크립트만 실행되는 콘텐츠 보안 정책(CSP)
- 비공개 글·사진 보호, 사진 업로드 시 위치 정보(GPS) 자동 제거
- 편집기(TinyMCE)는 외부 CDN 대신 사이트 안의 사본을 사용
- 업데이트 파일은 제작자의 서명(Ed25519)과 파일마다 지문(SHA-256)이 맞을 때만 설치

<br>

## 라이선스
- 코드: [MIT 라이선스](https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/blob/main/LICENSE)
- 함께 쓰는 글꼴·편집기: [THIRD-PARTY-NOTICES.md](https://github.com/welsya98/Personal-Website-for-Gamers-and-Writers/blob/main/THIRD-PARTY-NOTICES.md)

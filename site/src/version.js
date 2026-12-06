// 이 사이트의 버전과 업데이트 정보 (관리자 페이지의 업데이트 기능이 씀)

// 지금 버전. 새 릴리스를 만들 때 이 숫자를 먼저 올림 (tools/RELEASE.md 참고)
export const VERSION = '1.0.6';

// 새 버전을 받아 올 GitHub 저장소 (소유자/이름)
export const RELEASE_REPO = 'welsya98/Personal-Website-for-Gamers-and-Writers';

// 릴리스 서명 확인용 공개 열쇠 (Ed25519, base64 32바이트).
// 제작자의 PC 에서 만든 열쇠의 "공개" 부분이라 누구에게 보여도 괜찮음. 비어 있으면 원버튼 업데이트를 쓸 수 없음.
// 업데이트 파일(update.json)은 이 열쇠로 서명이 확인될 때만 받아들임 → GitHub 계정이 털려도 가짜 버전은 설치되지 않음
export const RELEASE_PUBLIC_KEY = 'CWBd5TyBiTzqQ1U1mgVUR7qASqnYSki4mCt6J8RJvuk=';

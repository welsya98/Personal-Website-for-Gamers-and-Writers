// 사이트 기본 설정 (제목·설명·카테고리 등은 관리자 화면의 "설정"에서 바꿈)

export const DEFAULT_SITE = {
  // 사이트 제목을 정하기 전에 임시로 보이는 이름
  title: '글러+겜덕후를 위한 무료 개인 홈페이지',
  desc: '',
  allLabel: '전체',
  profileLabel: '프로필',
  profileEnabled: true,
  newPostNotify: true, // 방문자 새 글 알림 (설정의 「관리 → 알림」에서 끔)
  // game: true 인 카테고리는 글쓰기에 게임 정보 입력란이 나옴
  categories: [
    { key: 'diary', name: '일기', game: false },
    { key: 'game', name: '게임 기록', game: true },
  ],
};

// ⚠️ 이 파일은 업데이트 때 바뀜. 아래 값은 Cloudflare 대시보드의 변수(같은 이름)로 바꾸세요.

// 대표 주소 (예: 'myblog.com'). *.workers.dev 방문자를 이 주소로 넘김. 잘못 적으면 사이트가 엉뚱한 곳으로 감
export const CANONICAL_HOST = '';

// 목록 한 페이지당 글 수
export const POSTS_PER_PAGE = 10;

// 이미지 1장당 최대 용량(MB). 최대 20 (Workers 메모리 한도 128MB 때문)
export const MAX_UPLOAD_MB = 20;

// 목록용 썸네일 가로 크기(px)
export const THUMB_WIDTH = 480;

// CSS·JS를 고쳤는데 반영이 안 되면 숫자를 올리세요.
export const ASSET_VER = '125';

// 로그인 유지 기간(일)
export const SESSION_DAYS = 14;

// 대시보드 변수로 같은 이름을 넣으면 그쪽이 우선
export function siteConfig(env = {}, base = { CANONICAL_HOST, POSTS_PER_PAGE, MAX_UPLOAD_MB, SESSION_DAYS }) {
  const num = (v, def, min, max) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const pick = (key, hardDefault, min, max) => num(env[key], num(base[key], hardDefault, min, max), min, max);
  return {
    // "https://myblog.com/" 처럼 적어도 호스트만 남김
    canonicalHost: String(env.CANONICAL_HOST ?? base.CANONICAL_HOST ?? '').trim()
      .replace(/^[a-z]+:\/\//i, '')
      .replace(/[/?#].*$/, '')
      .toLowerCase(),
    postsPerPage: pick('POSTS_PER_PAGE', 10, 1, 100),
    maxUploadMb: pick('MAX_UPLOAD_MB', 20, 1, 20), // Workers 메모리 한도
    sessionDays: pick('SESSION_DAYS', 14, 1, 365),
  };
}

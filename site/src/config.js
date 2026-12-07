// =====================================================
//  사이트 설정
//  사이트 제목·설명·카테고리·프로필 메뉴는 관리자 화면의 "설정"에서 바꿉니다.
//  아래 값은 설정을 한 번도 저장하지 않았을 때 쓰는 기본값입니다.
// =====================================================

export const DEFAULT_SITE = {
  // 사이트 제목을 정하기 전 헤더·탭 제목에 임시로 보이는 이름 (설정 화면의 입력란에는 넣지 않음)
  title: '글러+겜덕후를 위한 무료 개인 홈페이지',
  desc: '',
  allLabel: '전체',
  profileLabel: '프로필',
  profileEnabled: true,
  // game: true 인 카테고리는 글쓰기에서 게임 정보(게임명·플랫폼·플레이 시간·평점) 입력란이 나옵니다.
  categories: [
    { key: 'diary', name: '일기', game: false },
    { key: 'game', name: '게임 기록', game: true },
  ],
};

// ⚠️ 이 파일은 원버튼 업데이트 때 새 버전으로 바뀝니다. 아래 값을 여기서 고치지 말고,
//    Cloudflare 대시보드 → 이 사이트(Worker) → 설정 → 변수 및 비밀에 같은 이름으로 넣으세요 (README "설정을 바꾸고 싶어요").

// 대표 주소 (기본값 없음). 내 도메인(예: 'myblog.com')을 연결했다면 변수 CANONICAL_HOST 로 넣으세요.
// 그러면 *.workers.dev 주소로 들어온 방문자를 내 도메인의 같은 페이지로 넘겨 줍니다. (잘못 적으면 사이트가 다른 주소로 넘어가 버리니 주의!)
export const CANONICAL_HOST = '';

// 목록 한 페이지당 글 수
export const POSTS_PER_PAGE = 10;

// 이미지 1장당 최대 업로드 용량(MB). 요청 크기 한도(100MB)보다 훨씬 작게 둔 이유:
// 서버가 사진을 메모리에 올려 위치 정보를 지우는데, Workers 메모리 한도가 128MB 라 큰 사진은 실패할 수 있음.
// 20 보다 크게 적어도 20MB 로 맞춰집니다.
export const MAX_UPLOAD_MB = 20;

// 목록용 썸네일 가로 크기(px). 썸네일은 브라우저에서 만들어 함께 올립니다.
export const THUMB_WIDTH = 480;

// CSS·JS를 고쳤는데 반영이 안 되면 숫자를 올리세요.
export const ASSET_VER = '105';

// 로그인 유지 기간(일)
export const SESSION_DAYS = 14;

/**
 * 위 값은 기본값입니다. 대시보드의 변수(설정 → 변수 및 비밀)로 같은 이름을 넣으면 그쪽이 우선이고, 업데이트 뒤에도 남습니다.
 * (개발·시험용 wrangler.toml 의 [vars] 도 같은 변수로 들어옴)
 *   CANONICAL_HOST · POSTS_PER_PAGE · MAX_UPLOAD_MB(최대 20) · SESSION_DAYS
 */
export function siteConfig(env = {}, base = { CANONICAL_HOST, POSTS_PER_PAGE, MAX_UPLOAD_MB, SESSION_DAYS }) {
  // 숫자 설정: 범위를 벗어나면 끝값으로 맞춤. 숫자가 아니면 def. (wrangler.toml 값이든 이 파일 값이든 같은 범위를 적용)
  const num = (v, def, min, max) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const pick = (key, hardDefault, min, max) => num(env[key], num(base[key], hardDefault, min, max), min, max);
  return {
    // 주소만 남김: "https://myblog.com/" 처럼 적어도 myblog.com (그대로 쓰면 https://https://… 같은 깨진 주소로 보냄)
    canonicalHost: String(env.CANONICAL_HOST ?? base.CANONICAL_HOST ?? '').trim().replace(/^[a-z]+:\/\//i, '').replace(/[/?#].*$/, '').toLowerCase(),
    postsPerPage: pick('POSTS_PER_PAGE', 10, 1, 100),
    maxUploadMb: pick('MAX_UPLOAD_MB', 20, 1, 20), // 20MB 넘게는 안 됨 (Workers 메모리 한도)
    sessionDays: pick('SESSION_DAYS', 14, 1, 365),
  };
}

// 방문자 댓글: 이름 + 비밀번호로 작성·수정·삭제, 비밀 댓글은 비밀번호로 열람, 관리자만 답글
import {
  h, mbSubstr, nowKst, fmtDate, hashPassword, verifyPassword, csrfOk, sameOrigin, baseHeaders, ipHash, ipSaltOf, tooOften,
  json,
} from './lib.js';
import { readForm } from './http.js';

const NAME_MAX = 20;
const CONTENT_MAX = 2000;
const PW_MIN = 6;          // 새 댓글의 비밀번호 최소 길이 (예전 4자 댓글도 원래 비밀번호로 수정·삭제 가능)
const RATE_LIMIT = 5;          // 같은 사람(IP)이 10분에 댓글 최대 5개
const RATE_WINDOW_MIN = 10;
// 사이트 전체 한도: IP 를 바꿔 가며 도배하는 것 대비. 방문자 댓글이 10분에 이만큼 넘게 달리면 잠시 받지 않음 (관리자 답글은 상관없음)
// (작성 기록 comment_log 의 최근 GLOBAL_LIMIT 번째 시각만 봄 → 댓글이 많아도 읽는 양이 늘지 않고, 댓글을 지워도 숫자가 줄지 않음)
const GLOBAL_LIMIT = 60;
const FAIL_LIMIT = 10;         // 비밀번호를 10분에 10번 틀리면 잠시 막음 (한 사람: IPv6 /64)
// 주소를 바꿔 가며 계속 맞혀 보지 못하게 더 넓게도 셈: 같은 /48 전체, 그리고 댓글 하나에 대해 (어디서 오든)
const FAIL_LIMIT_48 = 50;
const FAIL_LIMIT_ONE = 30;
// 사이트 전체가 10분에 틀릴 수 있는 횟수: 주소(/48)를 계속 바꿔 가며 틀리는 요청이 기록을 끝없이 써서 D1 의 하루 쓰기 한도를 바닥내지 못하게
// (한도에 닿으면 미리 읽어 보는 단계에서 아무것도 쓰지 않고 거절. 글쓴이 자신의 시도는 이 한도를 받지 않음 → 남이 채워도 자기 댓글은 고치고 지울 수 있음)
const FAIL_GLOBAL = 100;
// 같은 /48 전체가 10분에 쓸 수 있는 댓글 (한 사람 한도 5개와 따로. 휴대폰 통신사는 한 /48 을 여러 가입자가 같이 쓰므로 넉넉히.
//  /48 하나를 통째로 가진 곳이 /64 를 바꿔 가며 쓰는 것을 막음 — 단골 예외로 사이트 전체 한도를 건너뛰는 경우에도)
const RATE_LIMIT_48 = 30;
// 이름에서 지우는 눈에 안 보이는 글자: 서식 문자 전체(\p{Cf} — 글자 방향 제어·행간 주석 기호 U+FFF9~FFFB·태그 문자 등)와
// 유니코드가 "보통은 안 보임"으로 정한 글자 전체(Default_Ignorable — 폭 0 문자·BOM·소프트 하이픈·한글 채움 문자 ㅤ·몽골 이체 선택자 등) + 빈 점자(U+2800).
// 단 이모지를 잇는 ZWJ(U+200D)와 이체자 선택자(U+FE00~FE0F, U+E0100~E01EF)는 저장하는 이름에 남김 (👨‍👩‍👧·❤️ 가 쪼개지지 않게)
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const KEEP_IN_NAME = /[\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const cleanName = (x) => String(x).normalize('NFC').replace(INVISIBLE, (ch) => (KEEP_IN_NAME.test(ch) ? ch : ''));
// 관리자 이름 비교용: 모양이 같은 글자를 한 가지로 맞춤 (저장하는 이름은 바꾸지 않음)
//  NFKC(전각 'ａｄｍｉｎ' → 'admin', 풀어 쓴 자모 → 완성형) + 보이지 않는 글자 전부 제거 + 띄어쓰기 제거 + 소문자
//  + 라틴 글자와 똑같이 생긴 다른 글자(키릴·그리스·체로키·아르메니아 문자, 작은 대문자)를 라틴으로. 대문자·소문자 모두
//    (소문자로 바꾼 뒤에만 보면 그리스 대문자 'Μ'처럼 소문자가 되면 모양이 달라지는 글자가 빠져나감)
//  + 'l'(소문자 엘)과 'i'는 같게 봄 ('ADMlN')
const LOOKALIKE = {
  // 키릴
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ӏ: 'l', һ: 'h', ԛ: 'q', ԝ: 'w', ү: 'y',
  А: 'a', В: 'b', Е: 'e', К: 'k', М: 'm', Н: 'h', О: 'o', Р: 'p', С: 'c', Т: 't', У: 'y', Х: 'x', Ѕ: 's', І: 'i', Ј: 'j', Ԛ: 'q', Ԝ: 'w', Ү: 'y', Ӏ: 'l', Һ: 'h',
  // 그리스
  ν: 'v', ο: 'o', α: 'a', ι: 'i', κ: 'k', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  Α: 'a', Β: 'b', Ε: 'e', Ζ: 'z', Η: 'h', Ι: 'i', Κ: 'k', Μ: 'm', Ν: 'n', Ο: 'o', Ρ: 'p', Τ: 't', Υ: 'y', Χ: 'x',
  // 라틴 확장·작은 대문자
  ı: 'i', ɑ: 'a', ɡ: 'g', ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ɢ: 'g', ʜ: 'h', ɪ: 'i', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n',
  ᴏ: 'o', ᴘ: 'p', ʀ: 'r', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z',
  // 체로키 (대문자 모양)·아르메니아
  Ꭺ: 'a', Ᏼ: 'b', Ꮯ: 'c', Ꭰ: 'd', Ꭼ: 'e', Ꮐ: 'g', Ꮋ: 'h', Ꭻ: 'j', Ꮶ: 'k', Ꮮ: 'l', Ꮇ: 'm', Ꮲ: 'p', Ꮪ: 's', Ꭲ: 't', Ꮩ: 'v', Ꮃ: 'w',
  ո: 'n', օ: 'o', ս: 'u', հ: 'h', ց: 'g',
};
const unLook = (x) => x.replace(/[^\x00-\x7F]/gu, (ch) => LOOKALIKE[ch] || ch);
const bareName = (x) => unLook(unLook(String(x).normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, '')).toLowerCase()).replace(/l/g, 'i');
const DELETED_TEXT = '삭제된 댓글입니다.'; // 답글이 달린 댓글을 지웠을 때만 표시

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL,
    parent_id  INTEGER,
    name       TEXT    NOT NULL,
    pw_hash    TEXT,
    content    TEXT    NOT NULL,
    is_secret  INTEGER NOT NULL DEFAULT 0,
    is_admin   INTEGER NOT NULL DEFAULT 0,
    is_deleted INTEGER NOT NULL DEFAULT 0,
    ip_hash    TEXT,
    ip48       TEXT,
    created_at TEXT    NOT NULL,
    updated_at TEXT
  )`,
  'CREATE INDEX IF NOT EXISTS idx_comments_post ON comments (post_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_comments_ip ON comments (ip_hash, created_at)',
  // (ip48 의 색인은 migrate.js 의 4번이 만듦: 예전 DB 를 다시 설치할 때는 이 칸이 아직 없으므로)
  // 비밀번호를 틀린 기록: 틀릴 때마다 한 줄 (ip_hash = 틀린 곳의 /64, ip48 = /48 묶음, cid = 댓글 번호 — handleComment 의 checkPw)
  // (ip48·cid 의 색인은 migrate.js 의 6번이 만듦: 예전 DB 에는 이 칸이 아직 없으므로)
  'CREATE TABLE IF NOT EXISTS comment_fails (ip_hash TEXT NOT NULL, created_at TEXT NOT NULL, ip48 TEXT, cid INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails ON comment_fails (ip_hash, created_at)',
];

/** 틀린 기록의 나머지 색인 (migrate.js 의 6번) */
export const COMMENT_FAILS_INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_ip48 ON comment_fails (ip48, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_cid ON comment_fails (cid, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_at ON comment_fails (created_at)',
];

/** 댓글 작성 기록 (도배 제한용. 새 설치·migrate.js 의 5번이 함께 씀) */
export const COMMENT_LOG_SQL = [
  'CREATE TABLE IF NOT EXISTS comment_log (ip_hash TEXT NOT NULL, ip48 TEXT, created_at TEXT NOT NULL, tok TEXT)',
  'CREATE INDEX IF NOT EXISTS idx_comment_log ON comment_log (ip_hash, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_log_ip48 ON comment_log (ip48, created_at)',
  // 댓글을 넣기 전 "방금 이 요청의 기록이 들어갔는지"(tok) 확인용 (기록이 쌓여도 표 전체를 훑지 않게)
  'CREATE INDEX IF NOT EXISTS idx_comment_log_tok ON comment_log (tok) WHERE tok IS NOT NULL',
];

/** 설치(/install) 때 한 번 실행 */
export async function ensureCommentsTable(env) {
  await env.DB.batch([...SCHEMA, ...COMMENT_LOG_SQL].map((s) => env.DB.prepare(s)));
}

const ERRORS = {
  pw: '비밀번호가 맞지 않습니다.',
  empty: '이름·비밀번호·내용을 모두 입력해 주세요.',
  pwshort: `비밀번호는 ${PW_MIN}자 이상으로 정해 주세요.`,
  name: '그 이름은 쓸 수 없습니다.',
  rate: `댓글을 너무 자주 작성했습니다. ${RATE_WINDOW_MIN}분 뒤에 다시 시도해 주세요.`,
  busy: '지금 댓글이 너무 많이 달리고 있어 잠시 받지 않습니다. 조금 뒤에 다시 시도해 주세요.',
  locked: `비밀번호를 여러 번 틀렸습니다. ${RATE_WINDOW_MIN}분 뒤에 다시 시도해 주세요.`,
  pwbusy: '지금 비밀번호 확인 요청이 너무 많아 잠시 받지 않습니다. 조금 뒤에 다시 시도해 주세요.',
  gone: '댓글을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.',
  denied: '권한이 없습니다.',
};

/** 관리자 닉네임 = 프로필 편집의 "닉네임" (없으면 '무명' — lib.js 의 loadSite 에서 정함) */
function adminName(c) {
  return c.site.adminNick;
}

function textToHtml(s) {
  return h(s).replace(/\r?\n/g, '<br>');
}

// ---------- 목록 + 작성 폼 ----------
/**
 * @param {object} c       요청 컨텍스트
 * @param {object} post    글
 * @param {string} back    처리 후 돌아올 주소 (/post?id=..&list=all 등)
 */
export async function renderComments(c, post, back) {
  const admin = c.session.admin;
  const { results: rows } = await c.env.DB.prepare(
    'SELECT id, parent_id, name, content, is_secret, is_admin, is_deleted, created_at, updated_at FROM comments WHERE post_id = ? ORDER BY id'
  ).bind(post.id).all();

  // 삭제된 답글은 표시하지 않고, 삭제된 댓글은 답글이 남아 있을 때만 "삭제된 댓글입니다."로 자리를 남김
  const replies = {};
  for (const r of rows) if (r.parent_id && !r.is_deleted) (replies[r.parent_id] = replies[r.parent_id] || []).push(r);
  const top = rows.filter((r) => !r.parent_id && (!r.is_deleted || (replies[r.id] || []).length));

  // 객체에 원래 있는 이름(constructor 등)이 ?cerr= 로 들어와도 엉뚱한 글이 나오지 않게, 목록에 직접 적은 것만 씀
  const cerr = c.url.searchParams.get('cerr');
  const err = cerr && Object.hasOwn(ERRORS, cerr) ? ERRORS[cerr] : '';
  const hidden = `<input type="hidden" name="post_id" value="${post.id}">
        <input type="hidden" name="back" value="${h(back)}">
        ${admin ? `<input type="hidden" name="csrf" value="${h(c.csrf)}">` : ''}`;
  const pwInput = '<input type="password" name="password" placeholder="작성할 때 정한 비밀번호" required autocomplete="off">';

  const item = (r, parent) => {
    if (r.is_deleted) {
      return `<li class="cmt cmt-deleted${parent ? ' cmt-reply' : ''}" id="c${r.id}">
      <div class="cmt-head"><span class="cmt-name">${h(r.is_admin ? adminName(c) : r.name)}</span><span class="cmt-date">${h(fmtDate(r.created_at))}</span></div>
      <div class="cmt-text">${DELETED_TEXT}</div>
    </li>`;
    }

    // 비밀 댓글(또는 비밀 댓글에 단 답글): 관리자는 바로, 작성자는 비밀번호로 열람
    const secret = !!(r.is_secret || (parent && parent.is_secret));
    const canRead = !secret || admin;
    const body = canRead
      ? `<div class="cmt-text">${textToHtml(r.content)}</div>`
      : '<div class="cmt-text cmt-locked">🔒 비밀 댓글입니다.</div>';
    const edited = r.updated_at ? ' <span class="cmt-edited">(수정됨)</span>' : '';

    // 방문자 비밀 댓글: [보기] → 비밀번호 확인 후 내용·답글이 열리고 [수정]이 나타남
    const lockedOwn = secret && !admin && !r.is_admin && !parent;
    const btns = [];
    if (r.is_admin) {
      if (admin) btns.push('<button type="button" data-act="edit">수정</button>', '<button type="button" data-act="delete">삭제</button>');
    } else if (admin) {
      btns.push('<button type="button" data-act="delete">삭제</button>');
    } else {
      if (lockedOwn) btns.push('<button type="button" data-act="unlock">보기</button>', '<button type="button" data-act="edit" hidden>수정</button>');
      else btns.push('<button type="button" data-act="edit">수정</button>');
      btns.push('<button type="button" data-act="delete">삭제</button>');
    }
    if (admin && !parent) btns.push('<button type="button" data-act="reply">답글</button>');

    const hasEdit = btns.some((b) => b.includes('"edit"'));
    const needPw = !admin;
    const unlockForm = lockedOwn ? `
        <form class="cmt-inline" data-for="unlock" method="post" action="/comment" hidden>
          ${hidden}<input type="hidden" name="action" value="unlock"><input type="hidden" name="id" value="${r.id}">
          <div class="cmt-row">${pwInput}<button type="submit" class="btn sm primary">확인</button></div>
          <p class="cmt-msg" aria-live="polite"></p>
        </form>` : '';
    // 수정·삭제·답글 칸은 스크립트가 있으면 버튼으로 펼치고(data-js-hidden → comments.js 가 hidden 으로 바꿈),
    // 스크립트를 끈 브라우저에서는 버튼 대신 칸이 그대로 보여 수정·삭제할 수 있음 (비밀 댓글 보기·그 수정 칸은 스크립트 필요라 숨김 그대로)
    const editForm = hasEdit ? `
        <form class="cmt-inline" data-for="edit" method="post" action="/comment" ${lockedOwn ? 'hidden' : 'data-js-hidden'}>
          ${hidden}<input type="hidden" name="action" value="edit"><input type="hidden" name="id" value="${r.id}">
          <textarea name="content" required maxlength="${CONTENT_MAX}" rows="3">${canRead ? h(r.content) : ''}</textarea>
          <div class="cmt-row">
            ${needPw ? pwInput : ''}
            <button type="submit" class="btn sm primary">수정 완료</button>
          </div>
        </form>` : '';
    // (삭제 버튼이 없는 댓글(방문자가 보는 관리자 댓글)에는 칸도 만들지 않음: 스크립트를 끈 브라우저에 쓸 수 없는 삭제 칸이 보이지 않게)
    const delForm = !btns.some((b) => b.includes('"delete"')) ? '' : `
        <form class="cmt-inline" data-for="delete" method="post" action="/comment" data-js-hidden>
          ${hidden}<input type="hidden" name="action" value="delete"><input type="hidden" name="id" value="${r.id}">
          <div class="cmt-row">
            ${needPw ? pwInput : '<span class="hint">이 댓글을 삭제할까요?</span>'}
            <button type="submit" class="btn sm danger">삭제</button>
          </div>
        </form>`;
    const replyForm = admin && !parent ? `
        <form class="cmt-inline" data-for="reply" method="post" action="/comment" data-js-hidden>
          ${hidden}<input type="hidden" name="action" value="reply"><input type="hidden" name="id" value="${r.id}">
          <textarea name="content" required maxlength="${CONTENT_MAX}" rows="3" placeholder="답글을 입력하세요${r.is_secret ? ' (비밀 댓글의 답글은 댓글 작성자와 관리자만 볼 수 있습니다)' : ''}"></textarea>
          <div class="cmt-row"><button type="submit" class="btn sm primary">답글 등록</button></div>
        </form>` : '';

    return `<li class="cmt${parent ? ' cmt-reply' : ''}${r.is_admin ? ' cmt-admin' : ''}" id="c${r.id}"${secret ? ' data-secret="1"' : ''}>
      <div class="cmt-head">
        <span class="cmt-name">${h(r.is_admin ? adminName(c) : r.name)}</span>${r.is_admin ? '<span class="cmt-badge">관리자</span>' : ''}${secret ? `<span class="cmt-badge lock"${canRead ? '' : ' hidden'}>비밀</span>` : ''}
        <span class="cmt-date">${h(fmtDate(r.created_at))}${edited}</span>
        ${btns.length ? `<span class="cmt-btns">${btns.join('')}</span>` : ''}
      </div>
      ${body}${unlockForm}${editForm}${delForm}${replyForm}
    </li>`;
  };

  const list = top.map((t) => item(t, null) + (replies[t.id] || []).map((r) => item(r, t)).join('')).join('');
  const count = rows.filter((r) => !r.is_deleted).length;

  const form = `<form class="cmt-form" method="post" action="/comment">
      ${hidden}<input type="hidden" name="action" value="create">
      <input type="text" name="website" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
      ${admin ? `<p class="hint">${h(adminName(c))}(관리자)로 작성됩니다.</p>` : `<div class="cmt-row">
        <input type="text" name="name" placeholder="이름" required maxlength="${NAME_MAX}" autocomplete="nickname">
        <input type="password" name="password" placeholder="비밀번호" title="댓글 수정·삭제, 비밀 댓글 열람에 씁니다 (${PW_MIN}자 이상)" required minlength="${PW_MIN}" autocomplete="new-password">
      </div>`}
      <textarea name="content" placeholder="댓글을 남겨 주세요" required maxlength="${CONTENT_MAX}" rows="4"></textarea>
      <div class="cmt-row cmt-submit">
        ${admin ? '' : '<label class="check"><input type="checkbox" name="secret" value="1"> 비밀 댓글</label>'}
        <button type="submit" class="btn primary sm">댓글 등록</button>
      </div>
    </form>`;

  return `<section class="comments" id="comments">
  <h2 class="cmt-title">댓글 <span class="count">${count}</span></h2>
  ${err ? `<p class="error">${h(err)}</p>` : ''}
  ${list ? `<ul class="cmt-list">${list}</ul>` : '<p class="cmt-empty">첫 댓글을 남겨 주세요.</p>'}
  ${form}
</section>`;
}

// ---------- 작성 / 열람 / 수정 / 삭제 / 답글 처리 ----------

function minutesAgo(min) {
  return new Date(Date.now() + 9 * 3600e3 - min * 60e3).toISOString().slice(0, 19).replace('T', ' ');
}

function safeBack(back, postId) {
  return typeof back === 'string' && /^\/post\?id=\d+(&list=all)?$/.test(back) ? back : `/post?id=${postId}`;
}

function go(url, hash, errCode) {
  const u = errCode ? `${url}&cerr=${errCode}` : url;
  return new Response(null, { status: 303, headers: baseHeaders({ Location: u + (hash ?? '#comments'), 'Cache-Control': 'no-store' }) });
}

export async function handleComment(c) {
  if (c.request.method !== 'POST') return go('/', '');
  const f = await readForm(c);
  const admin = c.session.admin;
  const postId = parseInt(f.get('post_id'), 10) || 0;
  const back = safeBack(String(f.get('back') || ''), postId);
  const action = String(f.get('action') || '');
  const id = parseInt(f.get('id'), 10) || 0;
  const content = mbSubstr(String(f.get('content') ?? '').replace(/\r\n/g, '\n').trim(), CONTENT_MAX);
  const isJson = action === 'unlock';
  const fail = (code, hash) => (isJson ? json({ error: ERRORS[code] || code }, 400) : go(back, hash ?? '#comments', code));

  // 다른 사이트에서 보낸 요청 차단 / 관리자는 보안 토큰까지 확인
  if (!sameOrigin(c.request)) return fail('denied');
  if (admin && !(await csrfOk(c.session, f.get('csrf')))) return fail('denied');

  // 글이 있고, 방문자가 볼 수 있는 글인지
  const post = await c.env.DB.prepare('SELECT id, is_private FROM posts WHERE id = ?').bind(postId).first();
  if (!post || (post.is_private && !admin)) return isJson ? fail('gone') : go('/', '');

  const db = c.env.DB;
  const now = nowKst();
  // 사람마다의 한도(10분에 5개·비밀번호 틀림)는 IPv6 /64 로 셈: 휴대폰 통신사는 한 /48 안의 주소를 많은 가입자에게 나눠 주므로,
  // 더 크게 묶으면 같은 통신사의 다른 방문자까지 막힘.
  // 단골 예외(사이트 전체 한도가 찼을 때)는 /48 로 셈: 서버 하나로도 /64 묶음을 수없이 받을 수 있어, 주소를 바꿔 가며 단골 행세를 하기 어렵게.
  const salt = await ipSaltOf(c);
  const ip = await ipHash(c.request, salt, 'comment');
  const ip48 = await ipHash(c.request, salt, 'comment48', 48);
  // (IPv4 는 묶지 않고 주소 하나로 세므로 ip·ip48 이 같은 곳을 가리킴: /48 쪽 한도는 IPv6 에서만 뜻이 있음)

  if (action === 'create') {
    if (f.get('website')) return go(back); // 스팸 로봇용 숨은 칸에 값이 있으면 조용히 무시
    if (!content) return fail('empty');
    if (admin) {
      // (글이 있을 때만: 위에서 확인한 뒤 그사이 글이 지워졌으면 주인 없는 댓글이 남지 않게)
      const r = await db.prepare(
        'INSERT INTO comments (post_id, name, content, is_admin, created_at) SELECT ?, ?, ?, 1, ? WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?)'
      ).bind(postId, adminName(c), content, now, postId).run();
      if (!r.meta.changes) return go('/', '');
      return go(back, '#c' + r.meta.last_row_id);
    }
    // 눈에 안 보이는 글자(폭 0 문자·글자 방향 제어·한글 채움 문자 등)는 지움
    //  → '관\u200b리자'처럼 보이는 모양은 같은데 아래 이름 검사를 피해 가거나, 빈칸처럼 보이는 이름을 쓰지 못하게
    // (저장하는 이름은 NFC 만: NFKC 로 저장하면 'ㅋㅋ'가 낱자 초성 'ᄏᄏ'로, '①'이 '1'로 바뀌어 버림)
    const name = mbSubstr(cleanName(f.get('name') ?? '').trim().replace(/\s+/g, ' '), NAME_MAX);
    const pw = String(f.get('password') ?? '');
    if (!name || !bareName(name) || !pw) return fail('empty'); // (ZWJ·이체 선택자만 남은 이름도 빈 이름)
    if (Array.from(pw).length < PW_MIN) return fail('pwshort');
    // 관리자로 보이는 이름은 못 씀 (띄어쓰기만 다른 '관 리 자'·전각·키릴 닮은꼴도 같게 봄. 관리자 닉네임 쪽도 같은 기준으로)
    if ([adminName(c), '관리자', '운영자', 'admin'].some((x) => bareName(x) === bareName(name))) return fail('name');

    // 같은 곳에서 1분에 10번 넘게 쓰면 DB 에 닿기 전에 거절 (한 사람 /64, 같은 /48 전체는 넉넉히 30번)
    if (tooOften('cmtnew', c.request, 10) || tooOften('cmtnew48', c.request, 30, 48)) return fail('rate');
    // 도배 제한: 댓글 표가 아니라 따로 남기는 작성 기록(comment_log)으로 셈
    //   (댓글 표로 세면 방문자가 자기 댓글을 지워 숫자를 되돌리며 끝없이 쓸 수 있었음)
    // 먼저 가볍게 세어 이미 넘었으면 비밀번호 해시(CPU 를 씀)를 만들기 전에 거절
    const since = minutesAgo(RATE_WINDOW_MIN);
    const recent = await db.prepare('SELECT COUNT(*) AS n FROM comment_log WHERE ip_hash = ? AND created_at >= ?').bind(ip, since).first();
    if (recent.n >= RATE_LIMIT) return fail('rate');
    // 같은 /48 전체 한도 (여기 걸린 사람은 자기가 많이 쓴 것이 아니므로 "지금 댓글이 많다"고 안내)
    const wideOk = '(SELECT COUNT(*) FROM comment_log WHERE ip48 = ? AND created_at >= ?) < ?';
    const wideArgs = [ip48, since, RATE_LIMIT_48];
    if (!(await db.prepare(`SELECT ${wideOk} AS ok`).bind(...wideArgs).first()).ok) return fail('busy');
    // 사이트 전체 한도가 차도 단골(1시간도 더 전에 단 댓글이 지금도 2개 이상 남아 있는 곳)은 씀 → 새 주소로 한도를 채워 진짜 방문자를 막는 것을 줄임
    // (조용할 때 여러 주소로 댓글을 하나씩 미리 달아 두고 단골 행세를 하기 어렵게, 개수와 시간을 넉넉히 요구)
    const regularBefore = minutesAgo(RATE_WINDOW_MIN + 60);
    // (1.3.3 까지의 댓글에는 ip48 칸이 없고 ip_hash 가 /48 묶음이었음 → 그 기록도 단골로 인정: 업데이트 직후에도 단골이 막히지 않게)
    const old48 = await ipHash(c.request, salt, 'comment', 48);
    const globalOk = `(COALESCE((SELECT created_at FROM comment_log ORDER BY rowid DESC LIMIT 1 OFFSET ${GLOBAL_LIMIT - 1}), '') < ?
      OR (SELECT COUNT(*) FROM comments WHERE (ip48 = ? OR (ip48 IS NULL AND ip_hash = ?)) AND created_at < ? AND is_deleted = 0) >= 2)`;
    const globalArgs = [since, ip48, old48, regularBefore];
    if (!(await db.prepare(`SELECT ${globalOk} AS ok`).bind(...globalArgs).first()).ok) return fail('busy');
    // 저장할 때 다시 한 번, 한 batch(한 덩어리)로: 상한 안일 때만 작성 기록을 남기고, 그 기록(tok)이 있을 때만 댓글을 넣음
    //   (세기와 저장을 따로 하면 동시에 보낸 댓글들이 모두 "아직 0개"를 보고 통과함)
    const tok = crypto.randomUUID();
    const [, r] = await db.batch([
      db.prepare(`INSERT INTO comment_log (ip_hash, ip48, created_at, tok)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM comment_log WHERE ip_hash = ? AND created_at >= ?) < ? AND ${wideOk} AND ${globalOk}`)
        .bind(ip, ip48, now, tok, ip, since, RATE_LIMIT, ...wideArgs, ...globalArgs),
      db.prepare(`INSERT INTO comments (post_id, name, pw_hash, content, is_secret, ip_hash, ip48, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM comment_log WHERE tok = ?) AND EXISTS (SELECT 1 FROM posts WHERE id = ?)`)
        .bind(postId, name, await hashPassword(pw), content, f.get('secret') ? 1 : 0, ip, ip48, now, tok, postId),
      db.prepare('DELETE FROM comment_log WHERE created_at < ?').bind(minutesAgo(60)), // 오래된 기록 정리
    ]);
    if (!r.meta.changes) {
      // 그사이 글이 지워졌으면: 남긴 작성 기록도 지우고(한도에 세지 않음) 첫 페이지로 (글이 없으니 돌아갈 곳이 없음)
      if (!(await db.prepare('SELECT 1 AS x FROM posts WHERE id = ?').bind(postId).first())) {
        await db.prepare('DELETE FROM comment_log WHERE tok = ?').bind(tok).run();
        return go('/', '');
      }
      // 동시에 온 댓글로 한도가 찬 경우: 어느 한도인지 다시 보고 알맞은 안내를 (/48 전체 한도·사이트 전체 한도면 busy)
      const again = await db.prepare(`SELECT ${wideOk} AND ${globalOk} AS ok`).bind(...wideArgs, ...globalArgs).first();
      return fail(again.ok ? 'rate' : 'busy');
    }
    return go(back, '#c' + r.meta.last_row_id);
  }

  const cm = await db.prepare(
    'SELECT * FROM comments WHERE id = ? AND post_id = ? AND is_deleted = 0').bind(id, postId).first();
  if (!cm) return fail('gone');
  const here = '#c' + id;

  // 방문자 비밀번호 확인 (틀린 횟수 제한 + 틀리면 1초 지연으로 무작위 대입 방지)
  // 로그인과 같은 방식: 이번 시도를 먼저 기록하고 세어서, 동시에 여러 개를 보내도 제한을 넘지 못하게.
  // 맞았거나 이미 잠겨 있으면 이번 기록은 지움 (틀린 시도만 남음)
  const checkPw = async () => {
    // 같은 곳에서 1분에 20번 넘게 시도하면 DB 에 닿기 전에 거절 (잠긴 뒤에도 계속 보내 D1 쓰기 한도를 쓰지 못하게)
    if (tooOften('cmtpw', c.request, 20) || tooOften('cmtpw48', c.request, 60, 48)) return 'locked';
    // 틀린 시도는 한 번에 한 줄만 씀 (ip_hash = 이 사람 /64, ip48 = 같은 /48, cid = 이 댓글) → 시도 하나가 쓰는 양이 늘지 않음
    // 네 가지로 셈 — [조건, 값, 한도, 걸렸을 때 안내]:
    //  이 사람(/64) 10번 · 같은 /48 전체 50번: 누구에게나
    //  이 댓글 30번 · 사이트 전체 100번: 그 댓글을 쓴 곳(같은 /64)에서 온 시도에는 적용하지 않음 — 남이(같은 통신사 이웃 포함) 일부러 계속 틀려
    //  글쓴이를 자기 댓글에서 잠가 두지 못하게
    // (1.3.3 까지의 댓글은 ip_hash 가 /48 묶음이었음 → 그 기록으로도 글쓴이를 알아봄.
    //  1.4.0 까지 쓰던 예전 형식의 기록(ip_hash 에 'c:번호'·'all' 등)은 이 셈에 거의 걸리지 않고 1시간 뒤 지워짐)
    const mine48 = cm.ip48 == null && cm.ip_hash === await ipHash(c.request, salt, 'comment', 48);
    const author = cm.ip_hash === ip || mine48;
    const since = minutesAgo(RATE_WINDOW_MIN);
    // (사이트 전체는 한도+1 줄까지만 셈: 기록이 아무리 많아도 읽는 양이 늘지 않게)
    const counts = [
      ['SELECT COUNT(*) AS n FROM comment_fails WHERE ip_hash = ? AND created_at >= ?', [ip, since], FAIL_LIMIT, 'locked'],
      ['SELECT COUNT(*) AS n FROM comment_fails WHERE ip48 = ? AND created_at >= ?', [ip48, since], FAIL_LIMIT_48, 'locked'],
      ...(author ? [] : [
        ['SELECT COUNT(*) AS n FROM comment_fails WHERE cid = ? AND created_at >= ?', [id, since], FAIL_LIMIT_ONE, 'locked'],
        ['SELECT COUNT(*) AS n FROM (SELECT 1 FROM comment_fails WHERE created_at >= ? LIMIT ?)', [since, FAIL_GLOBAL + 1], FAIL_GLOBAL, 'pwbusy'],
      ]),
    ];
    const countStmts = () => counts.map(([sql, args]) => db.prepare(sql).bind(...args));
    // 먼저 읽기만 해서 이미 한도에 닿았으면 아무것도 쓰지 않고 거절
    // (잠긴 뒤에도 계속 보내는 요청이 매번 기록을 쓰고 지워 D1 의 하루 쓰기 한도를 바닥내지 못하게. 읽기 한도는 훨씬 넉넉함)
    const pre = await db.batch(countStmts());
    const preHit = counts.find(([, , limit], i) => pre[i].results[0].n >= limit);
    if (preHit) return preHit[3];
    const res = await db.batch([
      db.prepare('INSERT INTO comment_fails (ip_hash, ip48, cid, created_at) VALUES (?, ?, CAST(? AS INTEGER), ?) RETURNING rowid AS id').bind(ip, ip48, id, now),
      db.prepare('DELETE FROM comment_fails WHERE created_at < ?').bind(minutesAgo(60)),
      ...countStmts(),
    ]);
    const mineId = res[0].results[0].id;
    const forget = () => db.prepare('DELETE FROM comment_fails WHERE rowid = ?').bind(mineId).run();
    const hit = counts.find(([, , limit], i) => res[2 + i].results[0].n > limit);
    if (hit) { await forget(); return hit[3]; }
    if (!cm.is_admin && cm.pw_hash && await verifyPassword(String(f.get('password') ?? ''), cm.pw_hash)) { await forget(); return 'ok'; }
    await new Promise((r) => setTimeout(r, 1000));
    return 'pw';
  };

  if (action === 'unlock') {
    // 비밀 댓글 작성자가 비밀번호로 내용과 거기 달린 관리자 답글을 열람
    if (cm.parent_id || cm.is_admin) return fail('denied');
    const res = await checkPw();
    if (res !== 'ok') return fail(res);
    const { results: reps } = await db.prepare(
      'SELECT id, content FROM comments WHERE parent_id = ? AND is_deleted = 0 ORDER BY id').bind(id).all();
    return json({ id, content: cm.content, replies: reps });
  }

  if (action === 'edit') {
    if (!content) return fail('empty', here);
    if (admin) {
      if (!cm.is_admin) return fail('denied', here);
    } else {
      const res = await checkPw();
      if (res !== 'ok') return fail(res, here);
    }
    // (지워지지 않은 댓글만: 비밀번호를 확인하는 사이 지워져 "삭제된 댓글" 자리만 남았으면 내용을 되살리지 않음)
    const u = await db.prepare('UPDATE comments SET content = ?, updated_at = ? WHERE id = ? AND is_deleted = 0').bind(content, now, id).run();
    if (!u.meta.changes) return fail('gone');
    return go(back, here);
  }

  if (action === 'delete') {
    if (!admin) {
      const res = await checkPw();
      if (res !== 'ok') return fail(res, here);
    }
    if (cm.parent_id) {
      // 답글: 깔끔하게 삭제. 원 댓글이 이미 "삭제된 댓글"이고 남은 답글이 없으면 원 댓글 자리도 정리
      await db.batch([
        db.prepare('DELETE FROM comments WHERE id = ?').bind(id),
        db.prepare(`DELETE FROM comments WHERE id = ? AND is_deleted = 1
                    AND NOT EXISTS (SELECT 1 FROM comments WHERE parent_id = ? AND is_deleted = 0)`).bind(cm.parent_id, cm.parent_id),
      ]);
      return go(back);
    }
    // 답글이 달린 댓글: 답글이 함께 사라지지 않도록 자리만 남기고 내용은 지움 → "삭제된 댓글입니다."
    // 답글이 없으면 통째로 지움. 확인과 지우기를 한 묶음으로 → 그 사이에 관리자가 답글을 달아도 답글이 고아가 되지 않음
    const replies = 'EXISTS (SELECT 1 FROM comments r WHERE r.parent_id = ? AND r.is_deleted = 0)';
    const [soft] = await db.batch([
      db.prepare(`UPDATE comments SET is_deleted = 1, content = '', pw_hash = NULL, updated_at = ? WHERE id = ? AND ${replies}`).bind(now, id, id),
      db.prepare(`DELETE FROM comments WHERE id = ? AND NOT ${replies}`).bind(id, id),
    ]);
    return soft.meta.changes ? go(back, here) : go(back);
  }

  if (action === 'reply') {
    if (!admin) return fail('denied', here);
    if (cm.parent_id) return fail('denied', here); // 답글에는 답글 불가 (한 단계만)
    if (!content) return fail('empty', here);
    // (원 댓글이 아직 있을 때만: 그사이 지워졌으면 갈 곳 없는 답글이 남지 않게)
    const r = await db.prepare(
      `INSERT INTO comments (post_id, parent_id, name, content, is_admin, created_at)
       SELECT ?, ?, ?, ?, 1, ? WHERE EXISTS (SELECT 1 FROM comments WHERE id = ? AND post_id = ? AND is_deleted = 0)`
    ).bind(postId, id, adminName(c), content, now, id, postId).run();
    if (!r.meta.changes) return fail('gone');
    return go(back, '#c' + r.meta.last_row_id);
  }

  return go(back);
}

// ---------- 관리자 알림: 아직 확인하지 않은 방문자 댓글 ----------
const SEEN_KEY = 'cmt_seen_id';
const NOTIFY_SHOW = 5;

/** 관리자가 페이지를 열 때마다 확인. 새 댓글이 없으면 null */
export async function unseenComments(env) {
  const seenRow = await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(SEEN_KEY).first();
  const seen = parseInt(seenRow && seenRow.v, 10) || 0;
  const where = 'c.is_admin = 0 AND c.is_deleted = 0 AND c.id > ?';
  const [cnt, list] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n, MAX(c.id) AS maxId FROM comments c JOIN posts p ON p.id = c.post_id WHERE ${where}`).bind(seen),
    env.DB.prepare(`SELECT c.id, c.post_id, c.name, c.content, c.is_secret, c.parent_id, c.created_at, p.title
                    FROM comments c JOIN posts p ON p.id = c.post_id WHERE ${where} ORDER BY c.id DESC LIMIT ?`).bind(seen, NOTIFY_SHOW),
  ]);
  const n = cnt.results[0].n;
  return n ? { count: n, maxId: cnt.results[0].maxId, items: list.results } : null;
}

/** 알림 팝업 HTML (오른쪽 위) */
export function notifyHtml(c, n) {
  const items = n.items.map((r) => {
    const text = mbSubstr(String(r.content).replace(/\s+/g, ' '), 40);
    return `<li><a href="/post?id=${r.post_id}#c${r.id}" data-notify-go>
        <span class="nt-post">${h(mbSubstr(r.title, 24))}</span>
        <span class="nt-body"><b>${h(r.name)}</b>${r.is_secret ? ' 🔒' : ''} ${h(text)}</span>
        <span class="nt-date">${h(fmtDate(r.created_at))}</span>
      </a></li>`;
  }).join('');
  return `<aside class="notify" id="notify" role="status" data-upto="${n.maxId}" data-csrf="${h(c.csrf)}">
  <div class="nt-head">
    <strong>새 댓글 ${n.count}개</strong>
    <button type="button" class="nt-close" data-notify-close aria-label="닫기">×</button>
  </div>
  <ul class="nt-list">${items}</ul>
  ${n.count > n.items.length ? `<p class="nt-more">외 ${n.count - n.items.length}개</p>` : ''}
  <button type="button" class="btn sm nt-read" data-notify-read>모두 확인</button>
</aside>`;
}

/** 확인 처리: 이 번호까지의 댓글은 다시 알리지 않음 */
export async function markCommentsSeen(c) {
  if (!c.session.admin || c.request.method !== 'POST') return new Response(null, { status: 403, headers: baseHeaders() });
  const f = await readForm(c);
  if (!(await csrfOk(c.session, f.get('csrf')))) return new Response(null, { status: 400, headers: baseHeaders() });
  const upto = parseInt(f.get('upto'), 10) || 0;
  await c.env.DB.prepare(`INSERT INTO settings (k, v) VALUES (?, ?)
      ON CONFLICT(k) DO UPDATE SET v = CASE WHEN CAST(v AS INTEGER) < CAST(excluded.v AS INTEGER) THEN excluded.v ELSE v END`)
    .bind(SEEN_KEY, String(upto)).run();
  return new Response(null, { status: 204, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
}

/** 글을 지울 때 그 글의 댓글도 지우는 문장 (글이 없으면 댓글을 볼 곳이 없으므로. 글 삭제와 같은 묶음에 넣음) */
export const deleteCommentsStmt = (env, postId) => env.DB.prepare('DELETE FROM comments WHERE post_id = ?').bind(postId);

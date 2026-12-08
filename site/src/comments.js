// 방문자 댓글: 이름 + 비밀번호로 작성·수정·삭제, 비밀 댓글은 비밀번호로 열람, 관리자만 답글
import { h, mbSubstr, nowKst, minutesAgo, fmtDate } from './lib.js';
import {
  hashPassword, verifyPassword, csrfOk, sameOrigin, baseHeaders, ipHash, ipSaltOf, tooOften, json,
} from './security.js';
import { readForm } from './http.js';

const NAME_MAX = 20;
const CONTENT_MAX = 2000;
const PW_MIN = 6;
const RATE_LIMIT = 5; // 한 사람(/64) 10분에
const RATE_WINDOW_MIN = 10;
const GLOBAL_LIMIT = 60; // 사이트 전체 방문자 댓글 10분에 (IP 바꿔 가며 도배 대비)
const FAIL_LIMIT = 10; // 비밀번호 틀림 10분에: 한 사람(/64)
const FAIL_LIMIT_48 = 50; // 같은 /48 전체
const FAIL_LIMIT_ONE = 30; // 댓글 하나에 대해
// 사이트 전체 틀림 한도 (D1 쓰기 한도 보호). 글쓴이 본인은 예외 → 남이 채워도 자기 댓글은 고칠 수 있음
const FAIL_GLOBAL = 100;
const RATE_LIMIT_48 = 30; // 같은 /48 전체 10분에 (통신사가 /48 을 나눠 쓰므로 넉넉히)
// 이름에서 지우는 안 보이는 글자. 단 ZWJ·이체자 선택자는 남김 (이모지가 쪼개지지 않게)
const INVISIBLE = /[\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;
const KEEP_IN_NAME = /[\u200D\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;
const cleanName = (x) => String(x).normalize('NFC').replace(INVISIBLE, (ch) => (KEEP_IN_NAME.test(ch) ? ch : ''));
// 관리자 이름 비교용: 닮은꼴 글자(전각·키릴·그리스 등, 대소문자 모두)를 라틴으로 맞춤 (저장하는 이름은 그대로)
const LOOKALIKE = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ӏ: 'l', һ: 'h', ԛ: 'q', ԝ: 'w', ү: 'y',
  А: 'a', В: 'b', Е: 'e', К: 'k', М: 'm', Н: 'h', О: 'o', Р: 'p', С: 'c', Т: 't', У: 'y', Х: 'x', Ѕ: 's', І: 'i', Ј: 'j', Ԛ: 'q', Ԝ: 'w', Ү: 'y', Ӏ: 'l', Һ: 'h',
  ν: 'v', ο: 'o', α: 'a', ι: 'i', κ: 'k', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  Α: 'a', Β: 'b', Ε: 'e', Ζ: 'z', Η: 'h', Ι: 'i', Κ: 'k', Μ: 'm', Ν: 'n', Ο: 'o', Ρ: 'p', Τ: 't', Υ: 'y', Χ: 'x',
  ı: 'i', ɑ: 'a', ɡ: 'g', ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ɢ: 'g', ʜ: 'h', ɪ: 'i', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n',
  ᴏ: 'o', ᴘ: 'p', ʀ: 'r', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z',
  Ꭺ: 'a', Ᏼ: 'b', Ꮯ: 'c', Ꭰ: 'd', Ꭼ: 'e', Ꮐ: 'g', Ꮋ: 'h', Ꭻ: 'j', Ꮶ: 'k', Ꮮ: 'l', Ꮇ: 'm', Ꮲ: 'p', Ꮪ: 's', Ꭲ: 't', Ꮩ: 'v', Ꮃ: 'w',
  ո: 'n', օ: 'o', ս: 'u', հ: 'h', ց: 'g',
};
const unLook = (x) => x.replace(/[^\x00-\x7F]/gu, (ch) => LOOKALIKE[ch] || ch);
const bareName = (x) => unLook(unLook(String(x).normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ''))
  .toLowerCase()).replace(/l/g, 'i');
const DELETED_TEXT = '삭제된 댓글입니다.';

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
  // ip48·cid 색인은 migrate.js 가 만듦 (예전 DB 엔 이 칸이 없음)
  'CREATE TABLE IF NOT EXISTS comment_fails (ip_hash TEXT NOT NULL, created_at TEXT NOT NULL, ip48 TEXT, cid INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails ON comment_fails (ip_hash, created_at)',
];

export const COMMENT_FAILS_INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_ip48 ON comment_fails (ip48, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_cid ON comment_fails (cid, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_fails_at ON comment_fails (created_at)',
];

// 작성 기록 (도배 제한용: 댓글을 지워도 숫자가 줄지 않게 따로 둠)
export const COMMENT_LOG_SQL = [
  'CREATE TABLE IF NOT EXISTS comment_log (ip_hash TEXT NOT NULL, ip48 TEXT, created_at TEXT NOT NULL, tok TEXT)',
  'CREATE INDEX IF NOT EXISTS idx_comment_log ON comment_log (ip_hash, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_log_ip48 ON comment_log (ip48, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_comment_log_tok ON comment_log (tok) WHERE tok IS NOT NULL',
];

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

function adminName(c) {
  return c.site.adminNick;
}

function textToHtml(s) {
  return h(s).replace(/\r?\n/g, '<br>');
}

// ---------- 목록 + 작성 폼 ----------
export async function renderComments(c, post, back) {
  const admin = c.session.admin;
  const { results: rows } = await c.env.DB.prepare(
    'SELECT id, parent_id, name, content, is_secret, is_admin, is_deleted, created_at, updated_at FROM comments WHERE post_id = ? ORDER BY id'
  ).bind(post.id).all();

  const replies = {};
  for (const r of rows) if (r.parent_id && !r.is_deleted) (replies[r.parent_id] = replies[r.parent_id] || []).push(r);
  const top = rows.filter((r) => !r.parent_id && (!r.is_deleted || (replies[r.id] || []).length));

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

    const secret = !!(r.is_secret || (parent && parent.is_secret));
    const canRead = !secret || admin;
    const body = canRead
      ? `<div class="cmt-text">${textToHtml(r.content)}</div>`
      : '<div class="cmt-text cmt-locked">🔒 비밀 댓글입니다.</div>';
    const edited = r.updated_at ? ' <span class="cmt-edited">(수정됨)</span>' : '';

    const lockedOwn = secret && !admin && !r.is_admin && !parent;
    const btns = [];
    if (r.is_admin) {
      if (admin) btns.push(
        '<button type="button" data-act="edit">수정</button>',
        '<button type="button" data-act="delete">삭제</button>',
      );
    } else if (admin) {
      btns.push('<button type="button" data-act="delete">삭제</button>');
    } else {
      if (lockedOwn) btns.push(
        '<button type="button" data-act="unlock">보기</button>',
        '<button type="button" data-act="edit" hidden>수정</button>',
      );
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
    const editForm = hasEdit ? `
        <form class="cmt-inline" data-for="edit" method="post" action="/comment" ${lockedOwn ? 'hidden' : 'data-js-hidden'}>
          ${hidden}<input type="hidden" name="action" value="edit"><input type="hidden" name="id" value="${r.id}">
          <textarea name="content" required maxlength="${CONTENT_MAX}" rows="3">${canRead ? h(r.content) : ''}</textarea>
          <div class="cmt-row">
            ${needPw ? pwInput : ''}
            <button type="submit" class="btn sm primary">수정 완료</button>
          </div>
        </form>` : '';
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

function safeBack(back, postId) {
  return typeof back === 'string' && /^\/post\?id=\d+(&list=all)?$/.test(back) ? back : `/post?id=${postId}`;
}

function go(url, hash, errCode) {
  const u = errCode ? `${url}&cerr=${errCode}` : url;
  return new Response(null, {
    status: 303,
    headers: baseHeaders({ Location: u + (hash ?? '#comments'), 'Cache-Control': 'no-store' }),
  });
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
  const fail = (code, hash) => (isJson
    ? json({ error: ERRORS[code] || code }, 400)
    : go(back, hash ?? '#comments', code));

  if (!sameOrigin(c.request)) return fail('denied');
  if (admin && !(await csrfOk(c.session, f.get('csrf')))) return fail('denied');

  const post = await c.env.DB.prepare('SELECT id, is_private FROM posts WHERE id = ?').bind(postId).first();
  if (!post || (post.is_private && !admin)) return isJson ? fail('gone') : go('/', '');

  const db = c.env.DB;
  const now = nowKst();
  // 사람별 한도는 /64 (통신사가 /48 을 나눠 씀), 단골 예외는 /48 (주소를 바꿔 가며 단골 행세 못하게)
  const salt = await ipSaltOf(c);
  const ip = await ipHash(c.request, salt, 'comment');
  const ip48 = await ipHash(c.request, salt, 'comment48', 48);

  if (action === 'create') {
    if (f.get('website')) return go(back); // 스팸 로봇용 숨은 칸
    if (!content) return fail('empty');
    if (admin) {
      // 글이 그사이 지워졌으면 넣지 않음
      const r = await db.prepare(
        'INSERT INTO comments (post_id, name, content, is_admin, created_at) SELECT ?, ?, ?, 1, ? WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?)'
      ).bind(postId, adminName(c), content, now, postId).run();
      if (!r.meta.changes) return go('/', '');
      return go(back, '#c' + r.meta.last_row_id);
    }
    // 저장은 NFC 만 (NFKC 로 저장하면 'ㅋㅋ'·'①' 이 바뀜)
    const name = mbSubstr(cleanName(f.get('name') ?? '').trim().replace(/\s+/g, ' '), NAME_MAX);
    const pw = String(f.get('password') ?? '');
    if (!name || !bareName(name) || !pw) return fail('empty');
    if (Array.from(pw).length < PW_MIN) return fail('pwshort');
    if ([adminName(c), '관리자', '운영자', 'admin'].some((x) => bareName(x) === bareName(name))) return fail('name');

    if (tooOften('cmtnew', c.request, 10) || tooOften('cmtnew48', c.request, 30, 48)) return fail('rate');
    const since = minutesAgo(RATE_WINDOW_MIN);
    const recent = await db.prepare('SELECT COUNT(*) AS n FROM comment_log WHERE ip_hash = ? AND created_at >= ?')
      .bind(ip, since).first();
    if (recent.n >= RATE_LIMIT) return fail('rate');
    const wideOk = '(SELECT COUNT(*) FROM comment_log WHERE ip48 = ? AND created_at >= ?) < ?';
    const wideArgs = [ip48, since, RATE_LIMIT_48];
    if (!(await db.prepare(`SELECT ${wideOk} AS ok`).bind(...wideArgs).first()).ok) return fail('busy');
    // 사이트 전체 한도가 차도 단골(1시간 전보다 오래된 댓글 2개 이상)은 씀
    const regularBefore = minutesAgo(RATE_WINDOW_MIN + 60);
    // ip48 칸이 없는 예전 댓글은 ip_hash 가 /48 이었음
    const old48 = await ipHash(c.request, salt, 'comment', 48);
    const globalOk = `(COALESCE((SELECT created_at FROM comment_log ORDER BY rowid DESC LIMIT 1 OFFSET ${GLOBAL_LIMIT - 1}), '') < ?
      OR (SELECT COUNT(*) FROM comments WHERE (ip48 = ? OR (ip48 IS NULL AND ip_hash = ?)) AND created_at < ? AND is_deleted = 0) >= 2)`;
    const globalArgs = [since, ip48, old48, regularBefore];
    if (!(await db.prepare(`SELECT ${globalOk} AS ok`).bind(...globalArgs).first()).ok) return fail('busy');
    // 한 batch 로 다시 셈 → 기록(tok)이 들어갔을 때만 댓글을 넣음 (동시 요청이 모두 통과하지 못하게)
    const tok = crypto.randomUUID();
    const [, r] = await db.batch([
      db.prepare(`INSERT INTO comment_log (ip_hash, ip48, created_at, tok)
        SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM comment_log WHERE ip_hash = ? AND created_at >= ?) < ? AND ${wideOk} AND ${globalOk}`)
        .bind(ip, ip48, now, tok, ip, since, RATE_LIMIT, ...wideArgs, ...globalArgs),
      db.prepare(`INSERT INTO comments (post_id, name, pw_hash, content, is_secret, ip_hash, ip48, created_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM comment_log WHERE tok = ?) AND EXISTS (SELECT 1 FROM posts WHERE id = ?)`)
        .bind(postId, name, await hashPassword(pw), content, f.get('secret') ? 1 : 0, ip, ip48, now, tok, postId),
      db.prepare('DELETE FROM comment_log WHERE created_at < ?').bind(minutesAgo(60)),
    ]);
    if (!r.meta.changes) {
      if (!(await db.prepare('SELECT 1 AS x FROM posts WHERE id = ?').bind(postId).first())) {
        await db.prepare('DELETE FROM comment_log WHERE tok = ?').bind(tok).run();
        return go('/', '');
      }
      const again = await db.prepare(`SELECT ${wideOk} AND ${globalOk} AS ok`)
        .bind(...wideArgs, ...globalArgs).first();
      return fail(again.ok ? 'rate' : 'busy');
    }
    return go(back, '#c' + r.meta.last_row_id);
  }

  const cm = await db.prepare(
    'SELECT * FROM comments WHERE id = ? AND post_id = ? AND is_deleted = 0').bind(id, postId).first();
  if (!cm) return fail('gone');
  const here = '#c' + id;

  // 방문자 비밀번호 확인: 로그인처럼 먼저 기록하고 세어 동시 요청도 한도를 넘지 못하게
  const checkPw = async () => {
    // DB 에 닿기 전에 거름 (D1 쓰기 한도 보호)
    if (tooOften('cmtpw', c.request, 20) || tooOften('cmtpw48', c.request, 60, 48)) return 'locked';
    // 글쓴이에게는 댓글별·사이트 전체 한도를 적용하지 않음 (남이 일부러 틀려 잠가 두지 못하게)
    const mine48 = cm.ip48 == null && cm.ip_hash === await ipHash(c.request, salt, 'comment', 48);
    const author = cm.ip_hash === ip || mine48;
    const since = minutesAgo(RATE_WINDOW_MIN);
    const counts = [
      ['SELECT COUNT(*) AS n FROM comment_fails WHERE ip_hash = ? AND created_at >= ?', [ip, since], FAIL_LIMIT, 'locked'],
      ['SELECT COUNT(*) AS n FROM comment_fails WHERE ip48 = ? AND created_at >= ?', [ip48, since], FAIL_LIMIT_48, 'locked'],
      ...(author ? [] : [
        ['SELECT COUNT(*) AS n FROM comment_fails WHERE cid = ? AND created_at >= ?', [id, since], FAIL_LIMIT_ONE, 'locked'],
        ['SELECT COUNT(*) AS n FROM (SELECT 1 FROM comment_fails WHERE created_at >= ? LIMIT ?)',
          [since, FAIL_GLOBAL + 1], FAIL_GLOBAL, 'pwbusy'],
      ]),
    ];
    const countStmts = () => counts.map(([sql, args]) => db.prepare(sql).bind(...args));
    // 먼저 읽기만 해서 한도에 닿았으면 쓰지 않고 거절 (D1 쓰기 한도 보호)
    const pre = await db.batch(countStmts());
    const preHit = counts.find(([, , limit], i) => pre[i].results[0].n >= limit);
    if (preHit) return preHit[3];
    const res = await db.batch([
      // CAST: D1 은 JS 숫자를 REAL 로 넣음
      db.prepare('INSERT INTO comment_fails (ip_hash, ip48, cid, created_at) VALUES (?, ?, CAST(? AS INTEGER), ?) RETURNING rowid AS id')
        .bind(ip, ip48, id, now),
      db.prepare('DELETE FROM comment_fails WHERE created_at < ?').bind(minutesAgo(60)),
      ...countStmts(),
    ]);
    const mineId = res[0].results[0].id;
    const forget = () => db.prepare('DELETE FROM comment_fails WHERE rowid = ?').bind(mineId).run();
    const hit = counts.find(([, , limit], i) => res[2 + i].results[0].n > limit);
    if (hit) { await forget(); return hit[3]; }
    if (!cm.is_admin && cm.pw_hash && await verifyPassword(String(f.get('password') ?? ''), cm.pw_hash)) {
      await forget(); return 'ok';
    }
    await new Promise((r) => setTimeout(r, 1000));
    return 'pw';
  };

  if (action === 'unlock') {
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
    // is_deleted = 0: 확인하는 사이 지워졌으면 되살리지 않음
    const u = await db.prepare('UPDATE comments SET content = ?, updated_at = ? WHERE id = ? AND is_deleted = 0')
      .bind(content, now, id).run();
    if (!u.meta.changes) return fail('gone');
    return go(back, here);
  }

  if (action === 'delete') {
    if (!admin) {
      const res = await checkPw();
      if (res !== 'ok') return fail(res, here);
    }
    if (cm.parent_id) {
      await db.batch([
        db.prepare('DELETE FROM comments WHERE id = ?').bind(id),
        db.prepare(`DELETE FROM comments WHERE id = ? AND is_deleted = 1
                    AND NOT EXISTS (SELECT 1 FROM comments WHERE parent_id = ? AND is_deleted = 0)`)
          .bind(cm.parent_id, cm.parent_id),
      ]);
      return go(back);
    }
    // 답글이 있으면 자리만 남김. 확인과 지우기를 한 batch 로 (그사이 단 답글이 고아가 되지 않게)
    const replies = 'EXISTS (SELECT 1 FROM comments r WHERE r.parent_id = ? AND r.is_deleted = 0)';
    const [soft] = await db.batch([
      db.prepare(`UPDATE comments SET is_deleted = 1, content = '', pw_hash = NULL, updated_at = ? WHERE id = ? AND ${replies}`)
        .bind(now, id, id),
      db.prepare(`DELETE FROM comments WHERE id = ? AND NOT ${replies}`).bind(id, id),
    ]);
    return soft.meta.changes ? go(back, here) : go(back);
  }

  if (action === 'reply') {
    if (!admin) return fail('denied', here);
    if (cm.parent_id) return fail('denied', here);
    if (!content) return fail('empty', here);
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

export async function unseenComments(env) {
  const seenRow = await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(SEEN_KEY).first();
  const seen = parseInt(seenRow && seenRow.v, 10) || 0;
  const where = 'c.is_admin = 0 AND c.is_deleted = 0 AND c.id > ?';
  const [cnt, list] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n, MAX(c.id) AS maxId FROM comments c JOIN posts p ON p.id = c.post_id WHERE ${where}`)
      .bind(seen),
    env.DB.prepare(`SELECT c.id, c.post_id, c.name, c.content, c.is_secret, c.parent_id, c.created_at, p.title
                    FROM comments c JOIN posts p ON p.id = c.post_id WHERE ${where} ORDER BY c.id DESC LIMIT ?`).bind(seen, NOTIFY_SHOW),
  ]);
  const n = cnt.results[0].n;
  return n ? { count: n, maxId: cnt.results[0].maxId, items: list.results } : null;
}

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

export async function markCommentsSeen(c) {
  if (!c.session.admin || c.request.method !== 'POST')
    return new Response(null, { status: 403, headers: baseHeaders() });
  const f = await readForm(c);
  if (!(await csrfOk(c.session, f.get('csrf')))) return new Response(null, { status: 400, headers: baseHeaders() });
  const upto = parseInt(f.get('upto'), 10) || 0;
  await c.env.DB.prepare(`INSERT INTO settings (k, v) VALUES (?, ?)
      ON CONFLICT(k) DO UPDATE SET v = CASE WHEN CAST(v AS INTEGER) < CAST(excluded.v AS INTEGER) THEN excluded.v ELSE v END`)
    .bind(SEEN_KEY, String(upto)).run();
  return new Response(null, { status: 204, headers: baseHeaders({ 'Cache-Control': 'no-store' }) });
}

// 글 삭제와 같은 batch 에 넣음
export const deleteCommentsStmt = (env, postId) => env.DB
  .prepare('DELETE FROM comments WHERE post_id = ?').bind(postId);

// 프로필 페이지: 정해진 틀(사진·닉네임·소개·좋아하는 것·키워드·기록)로 쓰고 보여주기
import { ASSET_VER } from './config.js';
import {
  h, mbSubstr, getSetting, upsertStmt, normColor, colorField, DEFAULT_PF_SOFT, DEFAULT_PF_INK,
} from './lib.js';
import { page, notFound, redirect, requireAdmin, requireCsrf, readForm } from './http.js';

const LIMITS = {
  eyebrow: 40, nickname: 30, tagline: 120, title: 30, intro: 3000,
  likes: 20, likeLabel: 20, likeText: 300,
  keywords: 30, keyword: 20,
  records: 50, year: 20, recTitle: 100, recDesc: 500,
};
const DEFAULT_TITLES = { intro: '소개', likes: '좋아하는 것', keywords: '키워드', records: '지금까지의 기록' };
const PHOTO_RE = /^\/uploads\/\d{4}\/\d{2}\/[\w-]+\.(jpg|png|gif|webp|avif)$/;

const clean = (v, max) => mbSubstr(String(v ?? '').replace(/\r\n/g, '\n').trim(), max);
const oneLine = (v, max) => clean(v, max).replace(/\s+/g, ' ');

/** 저장된 프로필 (없으면 null) */
async function loadProfile(env) {
  try { return normalize(JSON.parse((await getSetting(env, 'profile_data')) || 'null')); } catch { return null; }
}

/** 입력값을 안전한 모양으로 정리 (저장·표시 공통) */
function normalize(d) {
  if (!d || typeof d !== 'object') return null;
  const t = d.titles || {};
  const col = d.colors || {};
  return {
    // 꾸미기 색: soft = 프로필 사진 테두리·키워드 배경, ink = 키워드 글씨
    colors: { soft: normColor(col.soft) || DEFAULT_PF_SOFT, ink: normColor(col.ink) || DEFAULT_PF_INK },
    photo: PHOTO_RE.test(String(d.photo || '')) ? String(d.photo) : '',
    eyebrow: oneLine(d.eyebrow, LIMITS.eyebrow),
    nickname: oneLine(d.nickname, LIMITS.nickname),
    tagline: oneLine(d.tagline, LIMITS.tagline),
    intro: clean(d.intro, LIMITS.intro),
    titles: {
      intro: oneLine(t.intro, LIMITS.title) || DEFAULT_TITLES.intro,
      likes: oneLine(t.likes, LIMITS.title) || DEFAULT_TITLES.likes,
      keywords: oneLine(t.keywords, LIMITS.title) || DEFAULT_TITLES.keywords,
      records: oneLine(t.records, LIMITS.title) || DEFAULT_TITLES.records,
    },
    likes: (Array.isArray(d.likes) ? d.likes : []).slice(0, LIMITS.likes)
      .map((x) => ({ label: oneLine(x && x.label, LIMITS.likeLabel), text: oneLine(x && x.text, LIMITS.likeText) }))
      .filter((x) => x.label || x.text),
    keywords: (Array.isArray(d.keywords) ? d.keywords : []).slice(0, LIMITS.keywords)
      .map((k) => oneLine(String(k || '').replace(/^#+/, ''), LIMITS.keyword)).filter(Boolean),
    records: (Array.isArray(d.records) ? d.records : []).slice(0, LIMITS.records)
      .map((x) => ({ year: oneLine(x && x.year, LIMITS.year), title: oneLine(x && x.title, LIMITS.recTitle), desc: clean(x && x.desc, LIMITS.recDesc) }))
      .filter((x) => x.year || x.title || x.desc),
  };
}

const hasContent = (p) => !!(p && (p.photo || p.nickname || p.tagline || p.intro || p.likes.length || p.keywords.length || p.records.length));
const br = (s) => h(s).replace(/\n/g, '<br>');

// ---------- 보기 ----------
function renderProfileHtml(c, p) {
  const sections = [];
  if (p.intro) sections.push([p.titles.intro, `<div class="pf-intro">${br(p.intro)}</div>`]);
  if (p.likes.length) {
    sections.push([p.titles.likes, `<dl class="pf-likes">${p.likes.map((x) =>
      `<div><dt>${h(x.label)}</dt><dd>${h(x.text)}</dd></div>`).join('')}</dl>`]);
  }
  if (p.keywords.length) {
    sections.push([p.titles.keywords, `<ul class="pf-tags">${p.keywords.map((k) => `<li>#${h(k)}</li>`).join('')}</ul>`]);
  }
  if (p.records.length) {
    sections.push([p.titles.records, `<ol class="pf-records">${p.records.map((x) =>
      `<li><span class="pf-year">${h(x.year)}</span><div>${x.title ? `<b>${h(x.title)}</b>` : ''}${x.desc ? `<p>${br(x.desc)}</p>` : ''}</div></li>`).join('')}</ol>`]);
  }
  // 닉네임을 비워 두면 댓글과 같은 기본 이름('무명', lib.js 의 loadSite)으로 표시
  const name = p.nickname || c.site.adminNick;
  const initial = Array.from(name)[0];
  return `<header class="pf-top">
    ${p.photo ? `<img class="pf-photo" src="${h(p.photo)}" alt="프로필 사진" width="120" height="120">` : `<span class="pf-photo pf-photo-empty" aria-hidden="true">${h(initial)}</span>`}
    ${p.eyebrow ? `<p class="pf-eyebrow">${h(p.eyebrow)}</p>` : ''}
    <h1 class="pf-name">${h(name)}</h1>
    ${p.tagline ? `<p class="pf-tagline">${h(p.tagline)}</p>` : ''}
  </header>
  ${sections.map(([title, inner], i) => `<section class="pf-sec">
    <h2><span class="pf-num">${String(i + 1).padStart(2, '0')}</span>${h(title)}</h2>
    ${inner}
  </section>`).join('\n')}`;
}

export async function profilePage(c) {
  const admin = c.session.admin;
  if (!c.site.profileEnabled && !admin) return notFound(c);
  // 아직 저장한 적이 없으면 빈 틀 (방문자에게는 404, 관리자에게는 빈 페이지)
  const p = (await loadProfile(c.env)) || normalize({});
  if (!hasContent(p) && !admin) return notFound(c);
  return page(c, {
    title: p.nickname || c.site.adminNick, activeProfile: true, mainClass: 'container pf-wrap',
    desc: p.tagline || mbSubstr(p.intro.replace(/\s+/g, ' '), 150) || c.site.desc,
    ogImage: p.photo && /\.(jpe?g|png)$/i.test(p.photo) ? p.photo : null,
  }, `${admin ? '<p class="home-tools"><a class="btn sm" href="/about/edit">프로필 페이지 편집</a></p>' : ''}<article class="pf" style="--pf-soft:${p.colors.soft};--pf-ink:${p.colors.ink}">${renderProfileHtml(c, p)}</article>`);
}

// ---------- 편집 ----------
export async function profileForm(c, errors = []) {
  requireAdmin(c);
  const saved = await loadProfile(c.env);
  // 처음 편집할 때 닉네임 칸은 비워 둠 (예시 문구 '무명'이 보이고, 비운 채 저장하면 '무명'으로 표시)
  const p = saved || normalize({ eyebrow: "HELLO, I'M" });
  const likeRow = (x = { label: '', text: '' }) => `<li class="pe-row pe-like">
      <input type="text" data-f="label" value="${h(x.label)}" maxlength="${LIMITS.likeLabel}">
      <input type="text" data-f="text" value="${h(x.text)}" maxlength="${LIMITS.likeText}">
      ${rowBtns}</li>`;
  const recRow = (x = { year: '', title: '', desc: '' }) => `<li class="pe-row pe-rec">
      <input type="text" data-f="year" value="${h(x.year)}" maxlength="${LIMITS.year}">
      <div class="pe-rec-main">
        <input type="text" data-f="title" value="${h(x.title)}" maxlength="${LIMITS.recTitle}">
        <textarea data-f="desc" rows="2" maxlength="${LIMITS.recDesc}">${h(x.desc)}</textarea>
      </div>
      ${rowBtns}</li>`;
  const titleInput = (k) => `<input type="text" class="pe-sec-title" data-title="${k}" value="${h(p.titles[k])}" maxlength="${LIMITS.title}" aria-label="섹션 제목">`;

  // (data-fresh: 이 화면의 오류는 보낸 내용이 아니라 저장된 내용으로 다시 그린 것 → "고친 것 있음"으로 보지 않게. site.js 의 siteUnsaved)
  const body = `<div class="form-page settings-page pe"${errors.length ? ' data-fresh' : ''}>
  <h1>프로필 페이지 편집</h1>
  ${errors.map((e) => `<p class="error">${h(e)}</p>`).join('')}
  ${!saved ? '<p class="notice">저장하면 프로필 페이지가 이 틀(사진·닉네임·소개·좋아하는 것·키워드·기록)로 바뀝니다. 비워 둔 칸과 항목은 페이지에 나오지 않습니다.</p>' : '<p class="hint">비워 둔 칸과 항목은 페이지에 나오지 않습니다. 섹션 제목도 바꿀 수 있습니다.</p>'}
  <form id="profile-form" method="post" action="/about/edit" class="stack" autocomplete="off" data-csrf="${h(c.csrf)}">
    <input type="hidden" name="csrf" value="${h(c.csrf)}">
    <input type="hidden" name="profile_json" id="profile-json">

    <section class="set-group">
      <h2>프로필</h2>
      <div class="pe-photo">
        <span class="pe-photo-prev" data-photo-prev>${p.photo ? `<img src="${h(p.photo)}" alt="">` : '<em>사진 없음</em>'}</span>
        <input type="hidden" data-f-photo value="${h(p.photo)}">
        <div class="cmt-row">
          <label class="btn sm">사진 고르기<input type="file" accept="image/*" data-photo-file hidden></label>
          <button type="button" class="btn sm" data-photo-clear>사진 빼기</button>
          <span class="hint" data-photo-status></span>
        </div>
      </div>
      <label>작은 인사말 <small>닉네임 위에 작게 나옵니다</small>
        <input type="text" data-f="eyebrow" value="${h(p.eyebrow)}" maxlength="${LIMITS.eyebrow}">
      </label>
      <label>닉네임
        <input type="text" data-f="nickname" value="${h(p.nickname)}" maxlength="${LIMITS.nickname}" placeholder="무명">
      </label>
      <label>한 줄 소개
        <input type="text" data-f="tagline" value="${h(p.tagline)}" maxlength="${LIMITS.tagline}">
      </label>
    </section>

    <section class="set-group">
      <h2>${titleInput('intro')}</h2>
      <textarea data-f="intro" rows="6" maxlength="${LIMITS.intro}" placeholder="자기소개를 자유롭게 적어 주세요. Enter로 줄을 바꿀 수 있습니다.">${h(p.intro)}</textarea>
    </section>

    <section class="set-group">
      <h2>${titleInput('likes')}</h2>
      <ul class="pe-list" data-list="likes">${(p.likes.length ? p.likes : [undefined]).map((x) => likeRow(x)).join('')}</ul>
      <button type="button" class="btn sm" data-add="likes">+ 항목 추가</button>
      <template data-tpl="likes">${likeRow()}</template>
    </section>

    <section class="set-group">
      <h2>${titleInput('keywords')}</h2>
      <ul class="pf-tags pe-tags" data-tags>${p.keywords.map((k) => `<li data-k="${h(k)}">#${h(k)}<button type="button" aria-label="${h(k)} 빼기">×</button></li>`).join('')}</ul>
      <div class="cmt-row">
        <input type="text" data-tag-input maxlength="${LIMITS.keyword}" placeholder="키워드 입력 후 Enter">
        <button type="button" class="btn sm" data-tag-add>추가</button>
      </div>
    </section>

    <section class="set-group">
      <h2>${titleInput('records')}</h2>
      <ul class="pe-list" data-list="records">${(p.records.length ? p.records : [undefined]).map((x) => recRow(x)).join('')}</ul>
      <button type="button" class="btn sm" data-add="records">+ 기록 추가</button>
      <template data-tpl="records">${recRow()}</template>
      <p class="hint">위에서부터 순서대로 나옵니다. ▲▼로 순서를 바꿀 수 있어요.</p>
    </section>

    <section class="set-group" id="pf-colors">
      <h2>꾸미기</h2>
      ${colorField('data-pf-color="soft"', p.colors.soft, DEFAULT_PF_SOFT, '사진 테두리·키워드 배경')}
      ${colorField('data-pf-color="ink"', p.colors.ink, DEFAULT_PF_INK, '키워드 글씨')}
      <p class="pe-color-preview" data-pf-preview style="--pf-soft:${p.colors.soft};--pf-ink:${p.colors.ink}">
        <span class="pf-prev-photo" aria-hidden="true"></span>
        <span class="pf-tags"><span class="pf-prev-tag">#미리보기</span></span>
      </p>
      <p class="hint">다크 모드에서는 어두운 배경에 맞게 자동으로 조절됩니다.</p>
    </section>

    <div class="actions">
      <a class="btn" href="/about">취소</a>
      <button type="submit" class="btn primary">저장</button>
    </div>
  </form>
</div>`;
  return page(c, {
    title: '프로필 페이지 편집', noIndex: true, mainClass: 'container',
    extraScripts: `<script src="/assets/profile-edit.js?v=${ASSET_VER}"></script>`,
  }, body);
}

const rowBtns = `<span class="pe-btns">
        <button type="button" class="icon-btn sm" data-act="up" aria-label="위로">▲</button>
        <button type="button" class="icon-btn sm" data-act="down" aria-label="아래로">▼</button>
        <button type="button" class="btn sm danger" data-act="del">삭제</button>
      </span>`;

export async function profileSave(c) {
  requireAdmin(c);
  const f = await readForm(c);
  await requireCsrf(c, f.get('csrf'));
  const sent = String(f.get('profile_json') || '');
  // 편집 화면은 스크립트가 입력 칸들을 모아 profile_json 으로 보냄 → 비어 있으면 스크립트가 꺼진(또는 못 불러온) 것
  if (!sent) return profileForm(c, ['프로필 편집은 자바스크립트가 켜져 있어야 저장됩니다. 브라우저 설정을 확인하고 새로고침한 뒤 다시 시도하세요.']);
  let raw;
  try { raw = JSON.parse(sent); } catch { raw = null; }
  const p = normalize(raw);
  if (!p) return profileForm(c, ['내용을 읽지 못했습니다. 페이지를 새로고침한 뒤 다시 시도하세요.']);
  await c.env.DB.batch([
    upsertStmt(c.env, 'profile_data', JSON.stringify(p)),
    upsertStmt(c.env, 'profile_has_content', hasContent(p) ? '1' : '0'),
  ]);
  return redirect('/about#saved'); // #saved: 저장이 끝났다는 표시 → 되살리기용으로 남겨 둔 입력을 지움 (site.js)
}

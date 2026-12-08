// 업데이트 화면 (/settings/update). 동작은 updater.js
import { h, kstAt } from './lib.js';
import { VERSION } from './version.js';
import { updateClient } from './update-client.js';
import { page } from './http.js';
import { GUIDE_URL, updateSetup, isUpdate, loadJob, history } from './updater.js';

const UPDATE_CSS = `
.update-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.update-progress { height: 8px; background: var(--line, #ddd); border-radius: 4px; overflow: hidden; }
.update-progress > span { display: block; height: 100%; width: 0; background: var(--accent, #7044c4); transition: width .3s; }
.update-notes { margin-top: 18px; }
.update-notes > summary { color: var(--accent, #7044c4); font-size: 16px; font-weight: 700; cursor: pointer; width: fit-content; }
.update-notes a { color: var(--accent, #7044c4); }
.update-reinstall { margin-top: 20px; }
.update-notes .notes-body { word-break: break-word; font-size: 14px; line-height: 1.7; background: var(--soft, #f4f4f4); padding: 12px 14px; border-radius: 6px; margin: 8px 0; }
.update-notes .notes-body h3, .update-notes .notes-body h4 { font-size: 15px; margin: 12px 0 4px; }
.update-notes .notes-body > :first-child { margin-top: 0; }
.update-notes .notes-body p { margin: 6px 0; }
.update-notes .notes-body ul, .update-notes .notes-body ol { margin: 4px 0; padding-left: 20px; }
.update-notes .notes-body code { font-family: inherit; font-size: 13px; background: rgba(127, 127, 127, .15); padding: 1px 4px; border-radius: 4px; }
.update-notes .notes-body hr { border: 0; border-top: 1px solid var(--line, #ddd); margin: 10px 0; }
.update-history { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.8; }
.checklist li.ok::before { content: "✓ "; color: #1a8f4c; }
.checklist li.ng::before { content: "✕ "; color: #b3261e; }
.checklist .why { color: #b3261e; font-size: 13px; }`;

/** GET /settings/update */
export async function updatePage(c) {
  const s = updateSetup(c.env, c.url);
  const hist = await history(c.env);
  const job = await loadJob(c.env);
  const why = (k) => (s.why[k] ? `<br><small class="why">${h(s.why[k])}</small>` : '');
  const step = (ok, text) => `<li class="${ok ? 'ok' : 'ng'}">${text}</li>`;
  const ready = !s.missing.length;
  const lastUpdate = hist.find(isUpdate);
  // 되돌리기: 마지막 버튼 업데이트로 설치한 버전이 지금 돌고 있을 때만 (그래야 "업데이트 전 버전"이 바로 앞 버전)
  const canRollback = !!(lastUpdate && lastUpdate.prev && lastUpdate.from !== VERSION && lastUpdate.to === VERSION);
  const body = `<div class="form-page settings-page" id="update-page" data-csrf="${h(c.csrf)}">
  <h1>업데이트</h1>
  <p class="hint">지금 버전: <b>${h(VERSION)}</b></p>

  <section class="set-group">
    <h2>새 버전</h2>
    <div data-update-info><p class="hint">새 버전을 확인하는 중…</p></div>
    <div class="update-actions">
      <button type="button" class="btn primary" data-update-run hidden>업데이트</button>
      <span class="hint" data-update-status aria-live="polite"></span>
    </div>
    <div class="update-progress" data-update-progress hidden><span></span></div>
    ${job ? '<p class="hint">이전에 하다 만 업데이트가 있습니다. 업데이트를 누르면 처음부터 다시 합니다.</p>' : ''}
    <p class="hint">업데이트는 마지막 "배포" 단계 전까지 실제 사이트에 영향을 주지 않습니다. 중간에 실패하거나 창을 닫아도 사이트는 지금 버전 그대로입니다.
      글·사진·설정은 바뀌지 않습니다.</p>
  </section>

  <section class="set-group">
    <h2>업데이트 설정</h2>
    <ul class="checklist">
      ${step(!!s.publicKey, '제작자 서명 확인 열쇠' + (s.publicKey ? '' : ' — 이 버전에는 아직 들어 있지 않습니다 (제작자가 넣은 버전을 한 번 직접 설치해야 합니다)'))}
      ${step(!!s.token, 'Cloudflare API 토큰 (비밀값 <code>CF_API_TOKEN</code>)' + why('token'))}
      ${step(!s.missing.includes('accountId'), 'Cloudflare 계정 ID (변수 <code>CF_ACCOUNT_ID</code>)' + why('accountId'))}
      ${step(!s.missing.includes('script'), `이 사이트의 Worker 이름${s.script ? `: <code>${h(s.script)}</code>` : ' (변수 <code>CF_WORKER_NAME</code>)'}` + why('script'))}
    </ul>
    ${ready ? '' : `<p class="hint">설정 방법은 <a href="${GUIDE_URL}" target="_blank" rel="noopener">설치 가이드</a>의
      <b>"업데이트 설정에 ✕ 표시가 있어요"</b> 항목을 보세요. 대시보드의 내 Worker 화면 → <b>설정</b> → <b>변수 및 비밀</b>에서 넣습니다.
      토큰에는 <b>"Workers Scripts: 편집" 권한 하나만</b> 주세요.<br>
      설정을 바꾼 뒤에는 이 페이지를 새로고침하세요.</p>`}
  </section>

  ${hist.length ? `<section class="set-group">
    <h2>기록</h2>
    <ul class="update-history">${hist.map((x) => `<li>${h(kstAt(x.at, 16))} · ${x.to === 'rollback' ? `${h(x.from)}에서 ${x.back ? h(x.back) : '이전 배포'}(으)로 되돌림` : x.from === x.to ? `${h(x.to)} 다시 설치` : `${h(x.from)} → ${h(x.to)}${x.manual ? ' (직접 배포)' : ''}`}</li>`).join('')}</ul>
    ${ready && canRollback ? `<p><button type="button" class="btn" data-update-rollback data-version="${h(lastUpdate.from)}">업데이트 전 버전(${h(lastUpdate.from)})으로 되돌리기</button></p>` : ''}
    <p class="hint">되돌려도 글·사진·설정은 그대로입니다.</p>
  </section>` : ''}

  <p><a class="btn" href="/settings#manage">설정으로 돌아가기</a></p>
</div>`;
  return page(c, {
    title: '업데이트', noIndex: true, mainClass: 'container',
    // 정적 파일(CSS·JS)이 깨져도 이 화면은 동작하게: 스크립트와 꼭 필요한 모양은 여기서 직접 넣음
    // (__name: 서버 코드를 묶는 도구(esbuild)가 함수 이름을 남기려고 끼워 넣는 도우미 — 브라우저에는 없으므로 같은 이름으로 넣어 줌)
    extraScripts: `<style>${UPDATE_CSS}</style>\n<script nonce="${h(c.nonce)}">var __name = function (f) { return f; };\n(${updateClient})();</script>`,
  }, body);
}

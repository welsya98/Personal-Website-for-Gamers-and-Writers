// 릴리스 확인: 업데이트 파일(update.json)의 서명과, 받아 온 파일 하나하나의 지문(SHA-256)을 확인
// 서명은 제작자의 PC 에서만 만들 수 있으므로(tools/sign-release.mjs), 서명이 맞으면 update.json 에 적힌 지문도 믿을 수 있고,
// 어디서 받아 온 파일이든 지문이 update.json 과 같아야만 씀

const fromB64 = (s) => Uint8Array.from(atob(String(s).trim()), (ch) => ch.charCodeAt(0));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** update.json 의 내용(바이트 그대로)과 서명(base64)을 공개 열쇠(base64)로 확인. 맞으면 true */
export async function verifySignature(manifestBytes, signatureB64, publicKeyB64) {
  if (!publicKeyB64 || !signatureB64) return false;
  try {
    const key = await crypto.subtle.importKey('raw', fromB64(publicKeyB64), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64(signatureB64), manifestBytes);
  } catch {
    return false; // 열쇠·서명 형식이 이상하면 실패로
  }
}

/** 파일 내용의 SHA-256 (16진수 64자) */
export async function sha256Hex(bytes) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

/** 버전 비교: '2.1.0' > '2.0.9' 이면 양수 */
export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

/** update.json 모양 확인 (서명이 맞더라도 형식이 이상하면 쓰지 않음) */
export function checkManifest(m) {
  const hex64 = /^[0-9a-f]{64}$/;
  if (!m || typeof m !== 'object') return '형식이 올바르지 않습니다.';
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) return '버전 형식이 올바르지 않습니다.';
  if (!/^[0-9a-f]{40}$/.test(m.commit || '')) return '커밋 정보가 올바르지 않습니다.';
  if (!m.worker || !hex64.test(m.worker.sha256 || '') || m.worker.file !== 'worker.js') return '서버 코드 정보가 올바르지 않습니다.';
  if (!Array.isArray(m.assets) || !m.assets.length) return '파일 목록이 비어 있습니다.';
  for (const a of m.assets) {
    if (!a || typeof a.path !== 'string' || !/^\/[\w./@-]+$/.test(a.path) || a.path.includes('..') || !hex64.test(a.sha256 || '') || !(a.size >= 0)
      || (a.cf !== undefined && !/^[0-9a-f]{32}$/.test(a.cf))) {
      return '파일 목록에 올바르지 않은 항목이 있습니다.';
    }
  }
  // 같은 파일이 두 번 적혀 있으면 거부 (개수는 맞지만 다른 파일이 빠진 목록이 될 수 있음)
  if (new Set(m.assets.map((a) => a.path)).size !== m.assets.length) return '파일 목록에 같은 파일이 두 번 들어 있습니다.';
  return '';
}

/** 바뀐 점 설명은 앞 32KB 까지만 보여 주고 저장함 (updater.js 의 notesOf 도 씀) */
export const NOTES_MAX = 32 * 1024;

/**
 * 릴리스 설명(마크다운) → 업데이트 화면에 보여 줄 HTML.
 * 릴리스 설명은 서명 대상이 아니므로(GitHub 계정이 털리면 바뀔 수 있음) 모든 글자를 먼저 이스케이프한 뒤,
 * 정해 둔 모양만 정해 둔 태그로 바꿈: 제목(#), 점 목록(- * +)·번호 목록(1. 1) — 들여쓰기로 단계), 굵게(**), 코드(`), 구분선(---),
 * https 링크([글자](https://…)), 줄바꿈(<br>). 그 밖의 HTML 은 글자 그대로 보임 → 스크립트·속성을 넣을 수 없음
 */
export function notesToHtml(md) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[ch]);
  // 한 줄 안의 꾸밈: 코드(`…`)는 자리표(\0번호\0)로 잠시 빼 두고 굵게·링크를 바꾼 뒤 되돌림
  //  → 코드 안의 ** 는 그대로 두면서, **굵게 안에 `코드`가 든 문장**도 굵게로 나옴
  //  (링크 주소에는 자리표·태그가 들어가지 않게 함 → 주소 안에 <code>·<strong> 이 끼지 않음. 그런 주소는 링크로 바꾸지 않고 글자 그대로)
  const inline = (s) => {
    const codes = [];
    return esc(String(s).replace(/\0/g, ''))
      .replace(/`([^`]+)`/g, (m, code) => `\0${codes.push(code) - 1}\0`)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)\0<]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\0(\d+)\0/g, (m, k) => `<code>${codes[k]}</code>`);
  };

  // 설명 파일(notes.md)은 서명 대상이 아니므로 길이를 제한 (아주 긴 글로 업데이트 확인 화면이 처리 시간 한도에 걸리지 않게)
  const lines = String(md || '').slice(0, NOTES_MAX).replace(/\r\n?/g, '\n').replace(/<br\s*\/?>/gi, '\n').split('\n');
  let out = '';
  let para = [];
  const lists = []; // 열려 있는 목록마다 { ind: 들여쓰기 칸 수, tag: 'ul'(점) | 'ol'(번호) }
  const top = () => lists[lists.length - 1];
  const closeOne = () => { out += `</li></${lists.pop().tag}>`; };
  const flushPara = () => { if (para.length) { out += `<p>${para.join('<br>')}</p>`; para = []; } };
  const closeLists = () => { while (lists.length) closeOne(); };

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ').trimEnd(); // (정규식 /\s+$/ 는 공백이 아주 많은 줄에서 느려짐)
    if (!line.trim()) { flushPara(); continue; } // 빈 줄: 문단만 끊음 (목록은 이어 감)
    const head = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (head) { flushPara(); closeLists(); const tag = head[1].length <= 2 ? 'h3' : 'h4'; out += `<${tag}>${inline(head[2])}</${tag}>`; continue; }
    if (/^\s*([-*_])(\s*\1){2,}$/.test(line)) { flushPara(); closeLists(); out += '<hr>'; continue; }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      const ind = item[1].length;
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
      let sibling = false;
      if (lists.length && ind <= top().ind) {
        while (lists.length > 1 && ind < top().ind) closeOne(); // 바깥 단계로
        if (top().tag === tag) { out += '</li>'; sibling = true; } // 같은 목록의 다음 항목
        else closeOne(); // 같은 단계에서 점 ↔ 번호가 바뀌면 목록을 새로
      }
      // 새 목록 또는 한 단계 안쪽. (두 단계 사이 들여쓰기로 바깥으로 나온 항목은 바깥 목록의 다음 항목으로 — <ul> 안에 바로 <ul> 이 생기지 않게)
      if (!lists.length || (ind > top().ind && !sibling)) { out += `<${tag}>`; lists.push({ ind, tag }); }
      out += `<li>${inline(item[3])}`;
      continue;
    }
    if (lists.length && /^\s/.test(line)) { out += `<br>${inline(line.trim())}`; continue; } // 목록 항목의 이어지는 줄
    closeLists();
    para.push(inline(line.trim()));
  }
  flushPara();
  closeLists();
  return out;
}

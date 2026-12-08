// 릴리스 확인: update.json 의 서명과 받은 파일마다의 SHA-256 지문 (지문이 다르면 쓰지 않음)

const fromB64 = (s) => Uint8Array.from(atob(String(s).trim()), (ch) => ch.charCodeAt(0));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function verifySignature(manifestBytes, signatureB64, publicKeyB64) {
  if (!publicKeyB64 || !signatureB64) return false;
  try {
    const key = await crypto.subtle.importKey('raw', fromB64(publicKeyB64), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, fromB64(signatureB64), manifestBytes);
  } catch {
    return false;
  }
}

export async function sha256Hex(bytes) {
  return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

export function compareVersions(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

export function checkManifest(m) {
  const hex64 = /^[0-9a-f]{64}$/;
  if (!m || typeof m !== 'object') return '형식이 올바르지 않습니다.';
  if (!/^\d+\.\d+\.\d+$/.test(m.version || '')) return '버전 형식이 올바르지 않습니다.';
  if (!/^[0-9a-f]{40}$/.test(m.commit || '')) return '커밋 정보가 올바르지 않습니다.';
  if (!m.worker || !hex64.test(m.worker.sha256 || '') || m.worker.file !== 'worker.js')
    return '서버 코드 정보가 올바르지 않습니다.';
  if (!Array.isArray(m.assets) || !m.assets.length) return '파일 목록이 비어 있습니다.';
  for (const a of m.assets) {
    if (!a || typeof a.path !== 'string' || !/^\/[\w./@-]+$/.test(a.path) || a.path.includes('..')
      || !hex64.test(a.sha256 || '') || !(a.size >= 0)
      || (a.cf !== undefined && !/^[0-9a-f]{32}$/.test(a.cf))) {
      return '파일 목록에 올바르지 않은 항목이 있습니다.';
    }
  }
  // 중복 거부 (개수는 맞는데 다른 파일이 빠진 목록이 될 수 있음)
  if (new Set(m.assets.map((a) => a.path)).size !== m.assets.length)
    return '파일 목록에 같은 파일이 두 번 들어 있습니다.';
  return '';
}

export const NOTES_MAX = 32 * 1024;

// 릴리스 설명(마크다운) → HTML. 서명 대상이 아니므로 전부 이스케이프한 뒤 정해 둔 모양만 태그로 바꿈
export function notesToHtml(md) {
  const esc = (s) => String(s).replace(/[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[ch]);
  // 코드(`…`)는 자리표로 잠시 빼 두고 굵게·링크를 바꾼 뒤 되돌림 (링크 주소엔 자리표·태그 금지)
  const inline = (s) => {
    const codes = [];
    return esc(String(s).replace(/\0/g, ''))
      .replace(/`([^`]+)`/g, (m, code) => `\0${codes.push(code) - 1}\0`)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https:\/\/[^\s)\0<]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\0(\d+)\0/g, (m, k) => `<code>${codes[k]}</code>`);
  };

  // 서명 대상이 아니므로 길이 제한 (처리 시간 한도 대비)
  const lines = String(md || '').slice(0, NOTES_MAX)
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .split('\n');
  let out = '';
  let para = [];
  const lists = []; // { ind: 들여쓰기, tag: 'ul' | 'ol' }
  const top = () => lists[lists.length - 1];
  const closeOne = () => { out += `</li></${lists.pop().tag}>`; };
  const flushPara = () => { if (para.length) { out += `<p>${para.join('<br>')}</p>`; para = []; } };
  const closeLists = () => { while (lists.length) closeOne(); };

  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ').trimEnd(); // 정규식 /\s+$/ 는 긴 공백에서 느려짐
    if (!line.trim()) { flushPara(); continue; } // 빈 줄은 문단만 끊음
    const head = /^\s*(#{1,6})\s+(.*)$/.exec(line);
    if (head) {
      flushPara(); closeLists();
      const tag = head[1].length <= 2 ? 'h3' : 'h4';
      out += `<${tag}>${inline(head[2])}</${tag}>`;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}$/.test(line)) { flushPara(); closeLists(); out += '<hr>'; continue; }
    const item = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flushPara();
      const ind = item[1].length;
      const tag = /\d/.test(item[2]) ? 'ol' : 'ul';
      let sibling = false;
      if (lists.length && ind <= top().ind) {
        while (lists.length > 1 && ind < top().ind) closeOne();
        if (top().tag === tag) { out += '</li>'; sibling = true; }
        else closeOne();
      }
      // sibling 이면 새 목록을 열지 않음 (<ul> 안에 바로 <ul> 이 생기지 않게)
      if (!lists.length || (ind > top().ind && !sibling)) { out += `<${tag}>`; lists.push({ ind, tag }); }
      out += `<li>${inline(item[3])}`;
      continue;
    }
    if (lists.length && /^\s/.test(line)) { out += `<br>${inline(line.trim())}`; continue; }
    closeLists();
    para.push(inline(line.trim()));
  }
  flushPara();
  closeLists();
  return out;
}

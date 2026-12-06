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
  return '';
}

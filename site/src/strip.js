// 업로드 이미지에서 위치 정보(GPS) 등 개인정보 메타데이터 제거
// - JPEG: EXIF 안의 GPS 정보만 지움(회전 정보 등은 유지), XMP·Photoshop(IPTC) 블록은 통째로 제거
// - PNG : eXIf·텍스트 청크 제거
// - WebP: EXIF·XMP 청크 제거
// - AVIF: 지울 수 없음 → EXIF·XMP 가 들어 있으면 null (업로드 거절. 편집기의 "WebP 변환"으로 올리면 다시 그려서 메타데이터가 없음)
// - GIF : 지울 수 없음 → XMP 등이 보이면 null (업로드 거절)
// - JPEG·PNG 의 그림이 끝난 뒤에 덧붙은 내용(휴대폰의 모션 포토 영상·두 번째 사진 등)은 잘라 냄 (거기에 위치 정보가 따로 있을 수 있음)
// 분석 중 이상한 구조를 만나면 해당 메타데이터 블록을 통째로 버림(안전한 쪽으로)
// 파일 구조 자체를 읽지 못했는데 메타데이터 표시(Exif·XMP 등)가 보이면 null → 업로드를 거절 (위치 정보가 남은 채 저장되지 않게)
// 지울 것이 없으면 사본을 만들지 않고 원본을 그대로 돌려줌 (큰 사진을 올릴 때 메모리를 아낌: Workers 메모리 한도 128MB)

export function stripMetadata(buf, ext) {
  try {
    if (ext === 'jpg') return stripJpeg(buf);
    if (ext === 'png') return stripPng(buf);
    if (ext === 'webp') return stripWebp(buf);
    // AVIF 는 위치 정보 등이 따로 붙은 항목(Exif·XMP)으로 들어 있음. 지우는 기능이 없으므로, 들어 있으면 받지 않음
    // (항목 목록은 파일 앞부분 meta 상자에 있음. 'Exif' 항목 종류 이름, XMP 항목의 종류 이름(application/rdf+xml)이나
    //  XMP 내용 표시가 보이면 있는 것으로 봄. XMP 내용은 사진 데이터 뒤에 있을 수 있어 종류 이름으로 먼저 잡음)
    if (ext === 'avif') return hasMetaSign(buf, AVIF_SIGNS) ? null : buf;
    if (ext === 'gif') return unsafe(buf);
  } catch {
    return unsafe(buf); // 읽다가 실패: 메타데이터가 있을 수 있으면 거절, 없으면 원본 그대로
  }
  return buf;
}

// 구조를 읽지 못한 파일에 메타데이터 표시가 있는지 (메타데이터는 보통 파일 앞부분에 있으므로 앞 256KB 만 봄)
const META_SIGNS = ['Exif\0\0', 'EXIF', 'eXIf', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const AVIF_SIGNS = ['Exif', 'application/rdf+xml', 'http://ns.adobe.com/xap/1.0/'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
function hasMetaSign(b, signs = META_SIGNS) {
  const n = Math.min(b.length, 256 * 1024);
  for (const sig of signs) {
    outer: for (let i = 0; i + sig.length <= n; i++) {
      if (b[i] !== sig[0]) continue;
      for (let k = 1; k < sig.length; k++) if (b[i + k] !== sig[k]) continue outer;
      return true;
    }
  }
  return false;
}
/** 구조를 읽지 못했을 때: 메타데이터가 있을 수 있으면 null(거절), 없으면 원본 */
const unsafe = (b) => (hasMetaSign(b) ? null : b);

const ascii = (b, s, e) => String.fromCharCode(...b.subarray(s, e));

// ---------- JPEG ----------
function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out = [b.subarray(0, 2)];
  let changed = false;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return unsafe(b); // 구조가 이상함
    if (b[i + 1] === 0xff) { i++; continue; } // 표식 앞의 채움 바이트(FF FF …)는 건너뜀 (JPEG 규격에서 허용)
    const marker = b[i + 1];
    if (marker === 0xda) { // SOS: 여기부터 화상 데이터 → 그림이 끝나는 곳(EOI)까지만 남김
      const eoi = jpegEnd(b, i);
      if (eoi < 0) return unsafe(b); // 끝 표시를 찾지 못함
      out.push(b.subarray(i, eoi));
      return changed || eoi < b.length ? concat(out) : b;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > b.length) return unsafe(b);
    const seg = b.subarray(i, end);
    const payload = b.subarray(i + 4, end);
    if (marker === 0xe1 && ascii(payload, 0, 6) === 'Exif\0\0') {
      const clean = new Uint8Array(seg); // 복사본에서 GPS만 지움 (EXIF 블록은 최대 64KB 라 복사해도 가벼움)
      const r = removeExifGps(clean.subarray(4 + 6));
      if (r !== 0) changed = true;
      if (r >= 0) out.push(clean); // 실패(-1)하면 EXIF 블록을 버림
    } else if (marker === 0xe1 && ascii(payload, 0, 28) === 'http://ns.adobe.com/xap/1.0/') {
      changed = true; // XMP: 위치·기기 정보가 들어 있을 수 있어 제거
    } else if (marker === 0xe1 && ascii(payload, 0, 34) === 'http://ns.adobe.com/xmp/extension/') {
      changed = true; // 확장 XMP도 제거
    } else if (marker === 0xed) {
      changed = true; // APP13 (Photoshop/IPTC): 위치 정보가 들어 있을 수 있어 제거
    } else {
      out.push(seg);
    }
    i = end;
  }
  return unsafe(b); // 화상 데이터(SOS)까지 가지 못함
}

/**
 * 첫 SOS 표식 위치에서 시작해 그림이 끝나는 곳(EOI 표식 FF D9 바로 뒤)의 위치. 못 찾으면 -1
 * 화상 데이터 안의 FF 는 뒤에 00(채움)이나 D0~D7(재시작 표식)만 오므로, 그 밖의 표식이 나오면 데이터가 끝난 것.
 * 점진적(progressive) JPEG 은 화상 데이터 사이에 길이가 있는 표식(SOS·DHT 등)이 끼므로 그 길이만큼 건너뜀
 */
function jpegEnd(b, i) {
  for (;;) {
    // 지금 i 는 길이가 있는 표식(SOS 등)의 시작
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2 || i + 2 + len > b.length) return -1;
    let j = i + 2 + len;
    // 화상 데이터를 건너뛰어 다음 표식까지 (FF 는 브라우저 내장 indexOf 로 빠르게 찾음)
    for (;;) {
      j = b.indexOf(0xff, j);
      if (j < 0 || j + 1 >= b.length) return -1;
      const m = b[j + 1];
      if (m === 0x00 || (m >= 0xd0 && m <= 0xd7) || m === 0xff) { j += m === 0xff ? 1 : 2; continue; }
      break;
    }
    if (b[j + 1] === 0xd9) return j + 2; // EOI
    i = j;
  }
}

/** TIFF(EXIF) 안의 GPS IFD를 0으로 덮어씀. 지웠으면 1, GPS 가 없으면 0, 구조가 이상하면 -1 */
function removeExifGps(t) {
  if (t.length < 8) return -1;
  const le = ascii(t, 0, 2) === 'II';
  if (!le && ascii(t, 0, 2) !== 'MM') return -1;
  const u16 = (o) => (le ? t[o] | (t[o + 1] << 8) : (t[o] << 8) | t[o + 1]);
  const u32 = (o) => (le ? (t[o] | (t[o + 1] << 8) | (t[o + 2] << 16) | (t[o + 3] << 24)) >>> 0
                         : ((t[o] << 24) | (t[o + 1] << 16) | (t[o + 2] << 8) | t[o + 3]) >>> 0);
  if (u16(2) !== 42) return -1;
  const ifd0 = u32(4);
  if (ifd0 + 2 > t.length) return -1;
  const n0 = u16(ifd0);
  if (ifd0 + 2 + n0 * 12 > t.length) return -1;

  let found = 0;
  for (let k = 0; k < n0; k++) {
    const e = ifd0 + 2 + k * 12;
    if (u16(e) !== 0x8825) continue; // GPSInfo 포인터
    const gps = u32(e + 8);
    if (gps + 2 > t.length) return -1;
    const n = u16(gps);
    if (gps + 2 + n * 12 + 4 > t.length) return -1;
    const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
    for (let j = 0; j < n; j++) {
      const g = gps + 2 + j * 12;
      const total = (SIZE[u16(g + 2)] || 1) * u32(g + 4);
      if (total > 4) {
        const off = u32(g + 8);
        if (off + total <= t.length) t.fill(0, off, off + total); // 값이 다른 곳에 있으면 그 자리도 지움
      }
    }
    t.fill(0, gps, gps + 2 + n * 12 + 4); // 항목 수 0 + 항목 + 다음 IFD 위치 모두 0
    found = 1;
  }
  return found;
}

// ---------- PNG ----------
function stripPng(b) {
  if (ascii(b, 1, 4) !== 'PNG') return b;
  const out = [b.subarray(0, 8)];
  let changed = false;
  let i = 8;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = ascii(b, i + 4, i + 8);
    const end = i + 12 + len;
    if (end > b.length) return unsafe(b);
    if (!['eXIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) out.push(b.subarray(i, end));
    else changed = true;
    i = end;
    if (type === 'IEND') break;
  }
  if (i < b.length) changed = true; // 그림 끝(IEND) 뒤에 덧붙은 내용은 버림
  return changed ? concat(out) : b;
}

// ---------- WebP ----------
function stripWebp(b) {
  if (ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 12) !== 'WEBP') return b;
  const out = [new Uint8Array(12)];
  out[0].set(b.subarray(0, 12));
  let i = 12;
  let vp8x = null;
  let changed = false;
  while (i + 8 <= b.length) {
    const fourcc = ascii(b, i, i + 4);
    const size = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > b.length) return unsafe(b);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      // VP8X(플래그를 고쳐야 함)만 복사, 나머지는 원본 조각을 그대로 씀
      const chunk = fourcc === 'VP8X' ? new Uint8Array(b.subarray(i, Math.min(end, b.length))) : b.subarray(i, Math.min(end, b.length));
      if (fourcc === 'VP8X') vp8x = chunk;
      out.push(chunk);
    } else {
      changed = true;
    }
    i = end;
  }
  if (!changed) return b;
  if (vp8x) vp8x[8] &= ~(0x08 | 0x04); // VP8X 플래그에서 EXIF·XMP 있음 표시 끄기
  const res = concat(out);
  const riff = res.length - 8;
  res[4] = riff & 0xff; res[5] = (riff >> 8) & 0xff; res[6] = (riff >> 16) & 0xff; res[7] = (riff >>> 24) & 0xff;
  return res;
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const r = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { r.set(p, o); o += p.length; }
  return r;
}

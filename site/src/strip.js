// 업로드 이미지에서 위치 정보(GPS) 등 개인정보 메타데이터 제거
// - JPEG: EXIF 안의 GPS 정보만 지움(회전 정보 등은 유지), XMP·Photoshop(IPTC) 블록은 통째로 제거
// - PNG : eXIf·텍스트 청크 제거
// - WebP: EXIF·XMP 청크 제거
// - AVIF: 지울 수 없음 → EXIF·XMP 가 들어 있으면(파일 전체를 봄) null (업로드 거절. 편집기의 "WebP 변환"으로 올리면 다시 그려서 메타데이터가 없음)
// - GIF : 덧붙은 정보 블록(XMP 등 응용 프로그램 확장·주석)을 지움. 움직이는 GIF 의 반복 설정(NETSCAPE2.0 등)은 남김
// - JPEG·PNG 의 그림이 끝난 뒤에 덧붙은 내용(휴대폰의 모션 포토 영상·두 번째 사진 등)은 잘라 냄 (거기에 위치 정보가 따로 있을 수 있음)
// 파일 구조를 끝까지 읽지 못하면(구조가 이상하거나 잘린 파일): 파일 전체에서 메타데이터 표시(Exif·XMP 등)를 찾아,
// 보이면 null → 업로드를 거절 (위치 정보가 남은 채 저장되지 않게), 없으면 원본 그대로
// 지울 것이 없으면 사본을 만들지 않고 원본을 그대로 돌려줌 (큰 사진을 올릴 때 메모리를 아낌: Workers 메모리 한도 128MB)

export function stripMetadata(buf, ext) {
  try {
    if (ext === 'jpg') return stripJpeg(buf);
    if (ext === 'png') return stripPng(buf);
    if (ext === 'webp') return stripWebp(buf);
    // AVIF 는 위치 정보 등이 따로 붙은 항목(Exif·XMP)으로 들어 있음. 지우는 기능이 없으므로, 들어 있으면 받지 않음
    // (항목 목록은 파일 앞부분 meta 상자에 있음. 'Exif' 항목 종류 이름, XMP 항목의 종류 이름(application/rdf+xml)이나
    //  XMP 내용 표시가 보이면 있는 것으로 봄. XMP 내용은 사진 데이터 뒤에 있을 수 있어 종류 이름으로 먼저 잡음)
    if (ext === 'avif') return avifHasMeta(buf) ? null : buf; // meta 상자가 사진 데이터 뒤에 있을 수도 있어 전체를 봄
    if (ext === 'gif') return stripGif(buf);
  } catch {
    return unsafe(buf); // 읽다가 실패: 메타데이터가 있을 수 있으면 거절, 없으면 원본 그대로
  }
  return buf;
}

// 구조를 읽지 못한 파일에 메타데이터 표시가 있는지 (파일 전체를 봄: 덧붙은 메타데이터는 파일 뒤쪽에 있을 수도 있음)
const META_SIGNS = ['Exif\0\0', 'EXIF', 'eXIf', 'exIf', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const AVIF_SIGNS = ['application/rdf+xml', 'http://ns.adobe.com/xap/1.0/'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const INFE = Uint8Array.from('infe', (ch) => ch.charCodeAt(0));
/**
 * AVIF 에 위치 정보 등(Exif·XMP 항목)이 들었는지.
 * Exif 항목은 항목 목록(infe 상자) 안의 종류 이름 'Exif' 로 찾음 → 사진 데이터 속에 우연히 'Exif' 네 글자가 있어도 오인하지 않음
 */
function avifHasMeta(b) {
  for (let i = b.indexOf(INFE[0]); i >= 0; i = b.indexOf(INFE[0], i + 1)) {
    if (b[i + 1] !== INFE[1] || b[i + 2] !== INFE[2] || b[i + 3] !== INFE[3]) continue;
    // infe 상자: 'infe' 뒤 버전·표시(4) + 항목 번호(2~4) + 보호(2) 다음에 종류 이름(4글자)
    if (ascii(b, i + 4, i + 20).includes('Exif')) return true;
  }
  return hasMetaSign(b, AVIF_SIGNS);
}
function hasMetaSign(b, signs = META_SIGNS, limit = b.length) {
  const n = Math.min(b.length, limit);
  for (const sig of signs) {
    // 첫 글자는 내장 indexOf 로 빠르게 찾고(큰 파일 전체를 볼 때도 가벼움), 나머지 글자를 비교
    for (let i = b.indexOf(sig[0]); i >= 0 && i + sig.length <= n; i = b.indexOf(sig[0], i + 1)) {
      let k = 1;
      while (k < sig.length && b[i + k] === sig[k]) k++;
      if (k === sig.length) return true;
    }
  }
  return false;
}
/** 구조를 읽지 못했을 때: 메타데이터가 있을 수 있으면 null(거절), 없으면 원본 */
const unsafe = (b) => (hasMetaSign(b) ? null : b);

const ascii = (b, s, e) => String.fromCharCode(...b.subarray(s, e));

// ---------- JPEG ----------
// 표식(FF xx)을 처음부터 끝(EOI)까지 차례로 읽음. 점진적(progressive) JPEG 처럼 화상 데이터(SOS) 사이에 표식이 끼어 있어도
// 같은 규칙으로 처리 → 그 사이에 넣어 둔 EXIF·XMP 도 지움. 끝(EOI) 뒤에 덧붙은 내용은 잘라 냄
function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out = [b.subarray(0, 2)];
  let changed = false;
  let i = 2;
  while (i + 2 <= b.length) {
    if (b[i] !== 0xff) return unsafe(b); // 구조가 이상함
    if (b[i + 1] === 0xff) { i++; continue; } // 표식 앞의 채움 바이트(FF FF …)는 건너뜀 (JPEG 규격에서 허용)
    const marker = b[i + 1];
    if (marker === 0xd9) { // EOI: 그림 끝. 뒤에 덧붙은 내용(모션 포토 영상·두 번째 사진 등)은 버림
      out.push(b.subarray(i, i + 2));
      return changed || i + 2 < b.length ? concat(out) : b;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(b.subarray(i, i + 2)); i += 2; continue; }
    if (i + 4 > b.length) return unsafe(b);
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > b.length) return unsafe(b);
    const seg = b.subarray(i, end);
    const payload = b.subarray(i + 4, end);
    if (marker === 0xda) { // SOS: 머리 + 이어지는 화상 데이터를 다음 표식 앞까지 그대로
      const next = scanEnd(b, end);
      if (next < 0) { out.push(b.subarray(i)); return changed ? concat(out) : b; } // 끝 표시 없이 끝남(잘린 사진): 덧붙은 내용도 없음
      out.push(b.subarray(i, next));
      i = next;
      continue;
    }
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
    } else if (marker === 0xeb) {
      changed = true; // APP11 (JUMBF·C2PA 콘텐츠 인증 정보): 촬영 위치 등이 들어 있을 수 있어 제거
    } else {
      out.push(seg);
    }
    i = end;
  }
  return unsafe(b); // 끝(EOI) 표시까지 가지 못함
}

/**
 * 화상 데이터(SOS 머리 바로 뒤 j 부터)가 끝나는 곳 = 다음 표식의 위치. 못 찾으면 -1
 * 화상 데이터 안의 FF 는 뒤에 00(채움)이나 D0~D7(재시작 표식)만 오므로, 그 밖의 것이 오면 표식의 시작.
 * (FF 는 브라우저 내장 indexOf 로 빠르게 찾음)
 */
function scanEnd(b, j) {
  for (;;) {
    j = b.indexOf(0xff, j);
    if (j < 0 || j + 1 >= b.length) return -1;
    const m = b[j + 1];
    if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { j += 2; continue; }
    return j; // FF FF(채움)·다른 표식 → 표식 읽기로 돌아감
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
    // eXIf: EXIF, exIf·zxIf: 예전 프로그램(ImageMagick 등)이 쓰던 EXIF, tEXt·zTXt·iTXt: 글(XMP 포함)
    if (!['eXIf', 'exIf', 'zxIf', 'tEXt', 'zTXt', 'iTXt'].includes(type)) out.push(b.subarray(i, end));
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

// ---------- GIF ----------
// 블록을 차례로 읽어, 응용 프로그램 확장(XMP·기타 정보)과 주석 확장을 버림. 움직이는 GIF 의 반복 설정(NETSCAPE2.0·ANIMEXTS1.0)은 남김.
// 끝 표시(3B) 뒤에 덧붙은 내용도 버림. 구조가 이상하면 unsafe (전체에서 메타데이터 표시를 찾아 있으면 거절)
function stripGif(b) {
  if (ascii(b, 0, 3) !== 'GIF' || b.length < 13) return unsafe(b);
  const subBlocksEnd = (j) => { // 크기가 붙은 작은 블록들(0 크기 블록으로 끝남)의 끝 위치
    for (;;) {
      if (j >= b.length) return -1;
      const n = b[j];
      j += 1 + n;
      if (n === 0) return j;
    }
  };
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1)); // 전체 색 목록
  const out = [b.subarray(0, i)];
  let changed = false;
  while (i < b.length) {
    const t = b[i];
    if (t === 0x3b) { // 끝
      out.push(b.subarray(i, i + 1));
      return changed || i + 1 < b.length ? concat(out) : b;
    }
    if (t === 0x2c) { // 그림 한 장: 머리 10바이트 (+ 그 그림의 색 목록) + LZW 최소 크기 1바이트 + 데이터 블록들
      let j = i + 10;
      if (j > b.length) return unsafe(b);
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 0x07) + 1));
      const end = subBlocksEnd(j + 1);
      if (end < 0) return unsafe(b);
      out.push(b.subarray(i, end));
      i = end;
    } else if (t === 0x21) { // 확장
      const label = b[i + 1];
      const end = subBlocksEnd(i + 2);
      if (end < 0) return unsafe(b);
      const app = label === 0xff ? ascii(b, i + 3, i + 3 + Math.min(11, b[i + 2] || 0)) : '';
      const keep = label === 0xf9 || label === 0x01 || (label === 0xff && (app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0'));
      if (keep) out.push(b.subarray(i, end)); else changed = true;
      i = end;
    } else {
      return unsafe(b);
    }
  }
  return unsafe(b); // 끝 표시 없이 끝남
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const r = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { r.set(p, o); o += p.length; }
  return r;
}

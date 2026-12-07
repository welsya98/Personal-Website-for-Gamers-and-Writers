// 업로드 이미지에서 위치 정보(GPS) 등 개인정보 메타데이터 제거
// - JPEG: EXIF 안의 GPS 정보와 미리보기 사진만 지움(회전 정보 등은 유지), XMP·Photoshop(IPTC)·C2PA 블록과 주석(COM)은 통째로 제거
// - PNG : eXIf·텍스트·C2PA(caBX)·저장 시각(tIME) 청크 제거
// - WebP: EXIF·XMP·C2PA 청크 제거, 전체 크기(RIFF) 뒤에 덧붙은 내용도 잘라 냄
// - AVIF: 지울 수 없음 → EXIF·XMP 가 들어 있으면(파일 전체를 봄) null (업로드 거절. 편집기의 "WebP 변환"으로 올리면 다시 그려서 메타데이터가 없음)
// - GIF : 덧붙은 정보 블록(XMP 등 응용 프로그램 확장·주석)을 지움. 움직이는 GIF 의 반복 설정(NETSCAPE2.0 등)·색 프로필은 남김
// - JPEG·PNG 의 그림이 끝난 뒤에 덧붙은 내용(휴대폰의 모션 포토 영상·두 번째 사진 등)은 잘라 냄 (거기에 위치 정보가 따로 있을 수 있음)
// 파일 구조를 끝까지 읽지 못하면(구조가 이상하거나 잘린 파일): 파일 전체에서 메타데이터 표시(Exif·XMP 등)를 찾아,
// 보이면 null → 업로드를 거절 (위치 정보가 남은 채 저장되지 않게), 없으면 원본 그대로 (또는 읽지 못한 뒤쪽만 잘라 냄)
// 지울 것이 없으면 사본을 만들지 않고 원본을 그대로 돌려줌 (큰 사진을 올릴 때 메모리를 아낌: Workers 메모리 한도 128MB)
// 가볍게: 파일은 앞에서부터 한 번만 읽고, 남길 부분은 이어 붙은 구간끼리 합쳐 기록함.
//   조각이 비정상적으로 많은 파일(일부러 만든 파일)은 처리 시간·메모리를 쓰지 않도록 null (업로드 거절)

export function stripMetadata(buf, ext) {
  try {
    if (ext === 'jpg') return stripJpeg(buf);
    if (ext === 'png') return stripPng(buf);
    if (ext === 'webp') return stripWebp(buf);
    // AVIF 는 위치 정보 등이 따로 붙은 항목(Exif·XMP)으로 들어 있음. 지우는 기능이 없으므로, 들어 있으면 받지 않음
    // (항목 목록은 파일 앞부분 meta 상자에 있음. 'Exif' 항목 종류 이름, XMP 항목의 종류 이름(application/rdf+xml)이나
    //  XMP 내용 표시가 보이면 있는 것으로 봄. XMP 내용은 사진 데이터 뒤에 있을 수 있어 종류 이름으로 먼저 잡음)
    if (ext === 'avif') return avifHasMeta(buf) ? null : buf;
    if (ext === 'gif') return stripGif(buf);
  } catch {
    return unsafe(buf); // 읽다가 실패: 메타데이터가 있을 수 있으면 거절, 없으면 원본 그대로
  }
  return buf;
}

// 구조를 읽지 못한 파일에 메타데이터 표시가 있는지 (파일 전체를 봄: 덧붙은 메타데이터는 파일 뒤쪽에 있을 수도 있음)
const META_SIGNS = ['Exif\0\0', 'EXIF', 'eXIf', 'exIf', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
// 끝 표시 없는 JPEG 의 뒤쪽에서 찾는 표시 (글로 적힌 위치 정보 포함. 사진 데이터에 우연히 나올 일이 없을 만큼 긴 것만)
const TAIL_SIGNS = ['Exif\0\0', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0', 'x:xmpmeta', 'exif:GPS', 'GPSLatitude', 'GPSLongitude'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const AVIF_SIGNS = ['application/rdf+xml', 'http://ns.adobe.com/xap/1.0/'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const INFE = Uint8Array.from('infe', (ch) => ch.charCodeAt(0));
/**
 * AVIF 에 위치 정보 등(Exif·XMP 항목)이 들었는지.
 * 파일은 상자(크기 + 이름)를 이어 붙인 구조 → 맨 위 상자들만 크기로 건너뛰며 읽고, 사진 데이터 상자(mdat)를 뺀 상자 안만 봄
 * (항목 목록이 든 meta 상자가 사진 데이터 뒤에 있어도 찾음. 큰 사진 데이터를 훑지 않아 가벼움)
 * 상자 구조를 읽지 못하면 파일 전체를 봄
 */
function avifHasMeta(b) {
  const boxes = topBoxes(b);
  if (!boxes) return avifMetaIn(b);
  return boxes.some(([s, e, type]) => type !== 'mdat' && avifMetaIn(b.subarray(s, e)));
}
/** 맨 위 상자들의 [시작, 끝, 이름]. 구조가 이상하면 null */
function topBoxes(b) {
  const out = [];
  for (let i = 0; i < b.length;) {
    if (i + 8 > b.length || out.length >= 1000) return null;
    let size = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    let head = 8;
    if (size === 1) { // 64비트 크기
      if (i + 16 > b.length) return null;
      size = (((b[i + 8] << 24) | (b[i + 9] << 16) | (b[i + 10] << 8) | b[i + 11]) >>> 0) * 2 ** 32 + (((b[i + 12] << 24) | (b[i + 13] << 16) | (b[i + 14] << 8) | b[i + 15]) >>> 0);
      head = 16;
    } else if (size === 0) size = b.length - i; // 파일 끝까지
    if (size < head || i + size > b.length) return null;
    out.push([i, i + size, ascii(b, i + 4, i + 8)]);
    i += size;
  }
  return out;
}
/**
 * Exif 항목은 항목 목록(infe 상자) 안의 종류 이름 'Exif' 로 찾음 → 사진 데이터 속에 우연히 'Exif' 네 글자가 있어도 오인하지 않음.
 * XMP 는 항목 종류 이름(application/rdf+xml)이나 XMP 내용 표시로 찾음
 */
function avifMetaIn(b) {
  for (let i = b.indexOf(INFE[0]); i >= 0; i = b.indexOf(INFE[0], i + 1)) {
    if (b[i + 1] !== INFE[1] || b[i + 2] !== INFE[2] || b[i + 3] !== INFE[3]) continue;
    // infe 상자: 'infe' 뒤 버전·표시(4) + 항목 번호(2~4) + 보호(2) 다음에 종류 이름(4글자)
    if (ascii(b, i + 4, i + 20).includes('Exif')) return true;
  }
  return hasMetaSign(b, AVIF_SIGNS);
}
function hasMetaSign(b, signs = META_SIGNS) {
  // 첫 글자가 같은 표시끼리 묶어, 첫 글자는 내장 indexOf 로 빠르게 찾고(큰 파일 전체를 볼 때도 가벼움) 나머지 글자를 비교
  const groups = new Map();
  for (const sig of signs) groups.set(sig[0], [...(groups.get(sig[0]) || []), sig]);
  for (const [first, sigs] of groups) {
    for (let i = b.indexOf(first); i >= 0; i = b.indexOf(first, i + 1)) {
      for (const sig of sigs) {
        if (i + sig.length > b.length) continue;
        let k = 1;
        while (k < sig.length && b[i + k] === sig[k]) k++;
        if (k === sig.length) return true;
      }
    }
  }
  return false;
}
/** 구조를 읽지 못했을 때: 메타데이터가 있을 수 있으면 null(거절), 없으면 원본 */
const unsafe = (b) => (hasMetaSign(b) ? null : b);

const ascii = (b, s, e) => String.fromCharCode(...b.subarray(s, e));

// 남길 부분 모으기: 원본에서 이어 붙은 구간은 하나로 합쳐 기록 (조각마다 따로 기록하면 일부러 잘게 쪼갠 파일에서 메모리가 넘침)
const MAX_PARTS = 5000;    // 남길 구간이 이보다 많이 끊긴 파일은 거절 (보통 사진은 수십 개)
const MAX_STEPS = 50000;   // 읽는 조각(표식·청크·블록·채움 바이트) 수 한도 (보통 사진은 수백 개, 프레임이 아주 많은 GIF 도 수만 개 아래)
function collector(b) {
  const parts = [];
  let s = -1, e = -1, steps = 0;
  const flush = () => { if (s >= 0) parts.push(b.subarray(s, e)); s = e = -1; };
  return {
    keep(from, to) { if (from === e) e = to; else { flush(); s = from; e = to; } }, // 원본의 [from, to) 를 남김
    put(arr) { flush(); parts.push(arr); },                                       // 고친 사본을 남김
    tooMany: () => parts.length > MAX_PARTS || ++steps > MAX_STEPS,
    done() { flush(); return concat(parts); },
  };
}

// ---------- JPEG ----------
// 표식(FF xx)을 처음부터 끝(EOI)까지 차례로 읽음. 점진적(progressive) JPEG 처럼 화상 데이터(SOS) 사이에 표식이 끼어 있어도
// 같은 규칙으로 처리 → 그 사이에 넣어 둔 EXIF·XMP 도 지움. 끝(EOI) 뒤에 덧붙은 내용은 잘라 냄
function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out = collector(b);
  out.keep(0, 2);
  let changed = false;
  let i = 2;
  const scan = { steps: 0, rst: 0 };
  while (i + 2 <= b.length) {
    if (out.tooMany()) return null; // 표식이 비정상적으로 많음 (일부러 만든 파일)
    if (b[i] !== 0xff) return unsafe(b); // 구조가 이상함
    if (b[i + 1] === 0xff) { i++; continue; } // 표식 앞의 채움 바이트(FF FF …)는 건너뜀 (JPEG 규격에서 허용)
    const marker = b[i + 1];
    if (marker === 0xd9) { // EOI: 그림 끝. 뒤에 덧붙은 내용(모션 포토 영상·두 번째 사진 등)은 버림
      out.keep(i, i + 2);
      return changed || i + 2 < b.length ? out.done() : b;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.keep(i, i + 2); i += 2; continue; }
    if (i + 4 > b.length) return unsafe(b);
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > b.length) return unsafe(b);
    const payload = b.subarray(i + 4, end);
    if (marker === 0xda) { // SOS: 머리 + 이어지는 화상 데이터를 다음 표식 앞까지 그대로
      const next = scanEnd(b, end, scan);
      if (next === -2) return null; // 화상 데이터 속 표시가 비정상적으로 많음 (일부러 만든 파일)
      if (next < 0) { // 끝 표시 없이 끝남(잘린 사진)
        // 사진 데이터 뒤에 글로 된 메타데이터가 붙어 있을 수 있음(끝 표시가 없어 어디까지가 사진인지 알 수 없음) → 표시가 보이면 거절
        if (hasMetaSign(b.subarray(end), TAIL_SIGNS)) return null;
        out.keep(i, b.length);
        return changed ? out.done() : b;
      }
      out.keep(i, next);
      i = next;
      continue;
    }
    // 보통 'Exif\0\0' (둘째 0 대신 FF 를 쓰는 드문 프로그램도 있음). 대소문자만 다르게 적은 'EXIF\0\0'·'exif\0\0' 도 같은 EXIF 로 봄
    // (뒤에 TIFF 머리(II*\0 / MM\0*)가 바로 이어질 때만. 이름이 아예 다른 APP1 은 아래에서 통째로 지움)
    if (marker === 0xe1 && (ascii(payload, 0, 5) === 'Exif\0'
      || (ascii(payload, 0, 4).toLowerCase() === 'exif' && payload[4] === 0 && payload[5] === 0 && /^(II\*\0|MM\0\*)$/.test(ascii(payload, 6, 10))))) {
      const clean = b.slice(i, end); // 복사본에서 GPS만 지움 (EXIF 블록은 최대 64KB 라 복사해도 가벼움)
      const r = removeExifGps(clean.subarray(4 + 6));
      if (r !== 0) changed = true;
      if (r >= 0) out.put(clean); // 실패(-1)하면 EXIF 블록을 버림
    } else if (marker === 0xe1 && ascii(payload, 0, 28) === 'http://ns.adobe.com/xap/1.0/') {
      changed = true; // XMP: 위치·기기 정보가 들어 있을 수 있어 제거
    } else if (marker === 0xe1 && ascii(payload, 0, 34) === 'http://ns.adobe.com/xmp/extension/') {
      changed = true; // 확장 XMP도 제거
    } else if (marker === 0xed) {
      changed = true; // APP13 (Photoshop/IPTC): 위치 정보가 들어 있을 수 있어 제거
    } else if (marker === 0xeb) {
      changed = true; // APP11 (JUMBF·C2PA 콘텐츠 인증 정보): 촬영 위치 등이 들어 있을 수 있어 제거
    } else if (marker === 0xfe) {
      changed = true; // COM (주석): 편집 프로그램·사용자가 남긴 글. 그림에는 필요 없음
    } else if (marker === 0xe1) {
      changed = true; // EXIF·XMP 가 아닌 APP1 (이름이 살짝 다른 EXIF 등): 그림에는 필요 없음
    } else {
      out.keep(i, end);
    }
    i = end;
  }
  return unsafe(b); // 끝(EOI) 표시까지 가지 못함
}

/**
 * 화상 데이터(SOS 머리 바로 뒤 j 부터)가 끝나는 곳 = 다음 표식의 위치. 못 찾으면 -1, 채움·재시작 표식이 비정상적으로 많으면 -2
 * 화상 데이터 안의 FF 는 뒤에 00(채움)이나 D0~D7(재시작 표식)만 오므로, 그 밖의 것이 오면 표식의 시작.
 * (FF 는 브라우저 내장 indexOf 로 빠르게 찾음. 보통 사진은 256바이트에 하나꼴)
 */
function scanEnd(b, j, scan) {
  for (;;) {
    j = b.indexOf(0xff, j);
    if (j < 0 || j + 1 >= b.length) return -1;
    const m = b[j + 1];
    if (m === 0x00) { // 채움: 보통 사진은 256바이트에 하나꼴 → 64바이트에 하나보다 많으면 일부러 만든 파일
      if (++scan.steps > b.length / 64 + 50000) return -2;
      j += 2; continue;
    }
    if (m >= 0xd0 && m <= 0xd7) { // 재시작 표식: 블록마다 넣은 사진도 있어(단색에 가까운 큰 사진은 7바이트에 하나꼴) 따로 넉넉히 셈
      if (++scan.rst > b.length / 3 + 50000) return -2;
      j += 2; continue;
    }
    return j; // FF FF(채움)·다른 표식 → 표식 읽기로 돌아감
  }
}

/** TIFF(EXIF) 안의 GPS IFD·미리보기 사진(IFD1)·MakerNote·XMP/IPTC 값을 0으로 덮어씀. 지웠으면 1, 둘 다 없으면 0, 구조가 이상하면 -1 */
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

  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 }; // 값 종류별 크기
  // 항목 e 의 값이 있는 자리 [시작, 길이] (4바이트 이하는 항목 안에, 넘으면 다른 곳에)
  const where = (e) => { const len = (SIZE[u16(e + 2)] || 1) * u32(e + 4); return [len > 4 ? u32(e + 8) : e + 8, len]; };
  // 숫자 목록 값(SHORT·LONG)의 i 번째
  const num = (e, i) => { const [base] = where(e); return u16(e + 2) === 3 ? u16(base + i * 2) : u32(base + i * 4); };
  // 지워도 되는 자리만 지움: 머리말(0~8)·IFD0 표·Exif 표와 겹치는 자리는 건드리지 않음 (깨진 파일이 사진 방향·촬영 정보를 지우게 하지 않게).
  // 지우지 못했으면 false → 위치 정보·미리보기처럼 꼭 지워야 하는 것이면 EXIF 블록을 통째로 버림(-1)
  const keep = [[0, 8], [ifd0, ifd0 + 2 + n0 * 12 + 4]];
  const wipe = (off, len) => {
    if (!(len > 0 && off + len <= t.length) || keep.some(([a, b]) => off < b && off + len > a)) return false;
    t.fill(0, off, off + len); return true;
  };
  // (Exif·GPS 포인터, MakerNote 는 하나씩만: 같은 항목을 수없이 되풀이한 파일에서 같은 일을 반복하지 않게)
  const tagIn = (at, n, tag) => { for (let k = 0; k < n; k++) if (u16(at + 2 + k * 12) === tag) return at + 2 + k * 12; return 0; };
  // Exif 표 자리 (촬영 정보: 지키기)
  const exPtr = tagIn(ifd0, n0, 0x8769);
  const ex = exPtr ? u32(exPtr + 8) : 0;
  const nx = ex >= 8 && ex + 2 <= t.length ? u16(ex) : 0;
  const exOk = nx > 0 && ex + 2 + nx * 12 <= t.length;
  if (exOk) keep.push([ex, ex + 2 + nx * 12 + 4]);

  let found = 0;
  // 위치 정보(GPS)
  const gpsPtr = tagIn(ifd0, n0, 0x8825);
  // (위치 정보·Exif 포인터, MakerNote 가 둘 이상인 이상한 파일: 하나만 지우고 나머지를 남길 수 없으므로 EXIF 를 버림)
  const many = (at, n, tag) => { let g = 0; for (let k = 0; k < n; k++) if (u16(at + 2 + k * 12) === tag) g++; return g > 1; };
  if (many(ifd0, n0, 0x8825) || many(ifd0, n0, 0x8769) || (exOk && many(ex, nx, 0x927c))) return -1;
  // (위치 정보 포인터가 촬영 정보 칸 안에 있는 이상한 파일: 여기서는 따라가 지우지 않으므로 EXIF 를 버림. 미리보기 칸 쪽은 아래에서)
  if (exOk && tagIn(ex, nx, 0x8825)) return -1;
  if (gpsPtr) {
    const gps = u32(gpsPtr + 8);
    if (gps + 2 > t.length) return -1;
    const n = u16(gps);
    if (gps + 2 + n * 12 + 4 > t.length) return -1;
    for (let j = 0; j < n; j++) {
      const [vo, vl] = where(gps + 2 + j * 12);
      if (vl > 4 && !wipe(vo, vl)) return -1; // 값이 다른 곳에 있으면 그 자리도 지움
    }
    if (!wipe(gps, 2 + n * 12 + 4)) return -1; // 항목 수 0 + 항목 + 다음 IFD 위치 모두 0
    found = 1;
  }
  // 카메라 회사별 정보(MakerNote, Exif 안의 0x927C): 회사마다 미리보기 사진·기기 일련번호 등이 들어 있을 수 있어 내용을 지움
  const mn = exOk ? tagIn(ex, nx, 0x927c) : 0;
  if (mn) {
    const [mo, ml] = where(mn);
    if (ml > 4) {
      if (mo + ml > t.length) return -1; // 끝이 블록 밖: 어디까지인지 알 수 없어 다 지웠다고 할 수 없음 → EXIF 를 버림
      wipe(mo, ml); // (자리가 머리말·IFD0 을 가리키는 깨진 값이면 그 자리는 MakerNote 가 아니므로 그대로)
    }
    found = 1;
  }
  // EXIF 안에 따로 넣어 둔 XMP(0x02BC)·IPTC(0x83BB)·Photoshop 정보(0x8649): 위치·작성자 정보가 들어 있을 수 있어 내용을 지움
  // (포토샵·TIFF 계열 프로그램이 넣음. 4바이트 이하로 항목 안에 든 값은 정보가 될 수 없어 그대로)
  for (const [at, n] of exOk ? [[ifd0, n0], [ex, nx]] : [[ifd0, n0]]) {
    for (let k = 0; k < n; k++) {
      const e = at + 2 + k * 12, tag = u16(e);
      if (tag !== 0x02bc && tag !== 0x83bb && tag !== 0x8649) continue;
      const [vo, vl] = where(e);
      if (vl > 4 && !wipe(vo, vl)) return -1; // 지울 수 없는 자리(블록 밖 등)면 EXIF 를 통째로 버림
      found = 1;
    }
  }
  // 미리보기 사진(IFD1): 편집 프로그램이 새로 만들지 않았으면 잘라 내거나 흐리게 하기 전 원본 모습이 남아 있을 수 있어 지움
  //  - JPEG 미리보기(0x0201 위치·0x0202 길이)와 압축하지 않은 미리보기(0x0111 조각 위치들·0x0117 조각 길이들) 모두
  const nextAt = ifd0 + 2 + n0 * 12;
  const ifd1 = nextAt + 4 <= t.length ? u32(nextAt) : 0;
  if (ifd1) {
    // 깨진 파일(IFD1 자리가 블록 밖이거나 머리말·IFD0·Exif 표와 겹침): 미리보기가 어디 있는지 알 수 없어 다 지웠다고 할 수 없음 → EXIF 를 버림
    if (!(ifd1 >= 8 && ifd1 + 2 <= t.length)) return -1;
    const n1 = u16(ifd1);
    const end1 = ifd1 + 2 + n1 * 12 + 4;
    if (end1 > t.length || keep.some(([a, b]) => ifd1 < b && end1 > a)) return -1;
    if (tagIn(ifd1, n1, 0x8825) || tagIn(ifd1, n1, 0x8769)) return -1; // 미리보기 칸에 위치 정보·촬영 정보 포인터가 있는 이상한 파일
    if (u32(end1 - 4) !== 0) return -1; // 미리보기 뒤에 또 다른 칸(IFD2: 두 번째 미리보기 등)이 이어짐: 따라가 지우지 않으므로 EXIF 를 버림
    if (n1) {
      const jpg = tagIn(ifd1, n1, 0x0201), jlen = tagIn(ifd1, n1, 0x0202);
      if (jpg && !(jlen && wipe(u32(jpg + 8), num(jlen, 0)))) return -1; // 길이를 모르거나 지울 수 없으면 EXIF 를 통째로 버림
      const strips = tagIn(ifd1, n1, 0x0111), counts = tagIn(ifd1, n1, 0x0117);
      if (strips || counts) {
        if (!strips || !counts) return -1;
        const n = u32(strips + 4);
        if (n !== u32(counts + 4) || n > 4096) return -1; // 개수가 안 맞거나 터무니없이 많으면 다 지웠다고 할 수 없음 → EXIF 를 버림
        const [sb, sl] = where(strips), [cb, cl] = where(counts);
        if (!(sb + sl <= t.length && cb + cl <= t.length)) return -1;
        for (let k = 0; k < n; k++) if (!wipe(num(strips, k), num(counts, k))) return -1;
      }
      for (let k = 0; k < n1; k++) { const [vo, vl] = where(ifd1 + 2 + k * 12); if (vl > 4) wipe(vo, vl); } // 다른 곳에 있는 값들
      wipe(ifd1, end1 - ifd1);
    }
    t.fill(0, nextAt, nextAt + 4); // IFD0 → IFD1 연결도 끊음
    found = 1;
  }
  return found;
}

// ---------- PNG ----------
const PNG_DROP = new Set(['eXIf', 'exIf', 'zxIf', 'tEXt', 'zTXt', 'iTXt', 'caBX', 'tIME']); // caBX: C2PA(콘텐츠 인증 정보, 촬영 위치 등이 들어 있을 수 있음), tIME: 저장한 시각
const PNG_AHEAD = ['eXIf', 'exIf', 'zxIf', 'tEXt', 'zTXt', 'iTXt', 'caBX'].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
/** from 뒤에 글·EXIF 청크의 머리가 있는지: 이름 앞 4바이트가 청크 길이로 그럴듯할 때만 (그림 데이터 속의 우연한 네 글자에 속지 않게) */
function pngDropAhead(b, from, to = b.length) {
  for (const sig of PNG_AHEAD) {
    for (let k = b.indexOf(sig[0], Math.max(from, 4)); k >= 0 && k < to; k = b.indexOf(sig[0], k + 1)) {
      if (b[k + 1] !== sig[1] || b[k + 2] !== sig[2] || b[k + 3] !== sig[3]) continue;
      const len = ((b[k - 4] << 24) | (b[k - 3] << 16) | (b[k - 2] << 8) | b[k - 1]) >>> 0;
      if (len <= 0x1000000 && k + 4 + len <= b.length + 4) return true; // 길이가 파일 안에 들어감 (마지막 청크는 잘렸을 수 있어 조금 넉넉히)
    }
  }
  return false;
}
// 청크 확인값(CRC-32): 길이가 망가진 청크를 알아보는 데 씀
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crcOk(b, i, end) { // 청크 [i, end) 의 이름 + 데이터 확인값이 끝 4바이트와 같은지
  let c = 0xffffffff;
  for (let k = i + 4; k < end - 4; k++) c = CRC_TABLE[(c ^ b[k]) & 0xff] ^ (c >>> 8);
  return ((c ^ 0xffffffff) >>> 0) === (((b[end - 4] << 24) | (b[end - 3] << 16) | (b[end - 2] << 8) | b[end - 1]) >>> 0);
}
// 표준 청크 이름: 확인값을 따지지 않는 큰 그림 데이터 청크라도 이 이름이면 제자리에서 읽은 것으로 봄
const PNG_KNOWN = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV', 'cLLI', 'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT', 'oFFs', 'pCAL', 'sCAL', 'sTER', 'gIFg', 'dSIG']);
const PNG_CRC_MAX = 256 * 1024; // 청크가 이보다 작을 때만 확인값을 계산 (큰 청크까지 계산하면 느림: 무료 요금제는 요청마다 CPU 10ms)
// at 에서 온전한 청크가 시작하는지: 아는 이름 + 파일 안에서 끝남 + (작으면) 확인값까지 맞음. 파일 끝에 딱 닿아도 됨
function pngChunkAt(b, at) {
  if (at === b.length) return true;
  if (at + 12 > b.length) return false;
  const len = ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
  const end = at + 12 + len, type = ascii(b, at + 4, at + 8);
  if (end > b.length || !(PNG_KNOWN.has(type) || PNG_DROP.has(type))) return false;
  return len > PNG_CRC_MAX || crcOk(b, at, end);
}
function stripPng(b) {
  if (ascii(b, 1, 4) !== 'PNG') return b;
  const out = collector(b);
  out.keep(0, 8);
  let changed = false;
  let i = 8;
  // 마지막으로 "제자리에서 읽었다고 확신한" 청크의 데이터 시작 (그 청크의 길이가 넘치게 망가져 뒤의 청크를 삼켰을 수 있음).
  // 길이가 망가진 청크가 있었다면 그 뒤부터는 어긋난 자리를 읽은 것일 수 있으므로, 여기부터 끝까지에서 글·EXIF 흔적을 찾음
  let scanFrom = 8;
  // 어긋난 자리를 읽었다고 판단될 때: 확신한 곳 뒤에 글·EXIF 청크의 머리나 메타데이터 표시가 보이면 거절,
  // 없으면 지금 자리부터 끝까지를 그대로 남김 (scanTo: 그 앞까지만 봄. 지금 청크부터 끝까지를 버릴 때)
  const lost = (scanTo, keepRest) => {
    if (pngDropAhead(b, scanFrom, scanTo) || hasMetaSign(b.subarray(scanFrom, scanTo), TAIL_SIGNS)) return null;
    if (keepRest) out.keep(i, b.length); else changed = true;
    return changed ? out.done() : b;
  };
  while (i + 12 <= b.length) {
    if (out.tooMany()) return null; // 청크가 비정상적으로 많음
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const end = i + 12 + len;
    const type = b[i + 4] === 0x49 && b[i + 5] === 0x44 ? (b[i + 6] === 0x41 ? 'IDAT' : 'ID??') : ascii(b, i + 4, i + 8); // 가장 흔한 IDAT 는 글자로 바꾸지 않고 바로
    const drop = PNG_DROP.has(type);
    // 끝이 잘린 파일: 여기까지 걸러 낸 것을 쓰고, 잘린 마지막 청크도 같은 규칙으로 (그림 데이터면 남기고 글·EXIF 면 버림).
    // 단, 끝이 잘린 것이 아니라 중간 청크의 길이만 망가진 파일일 수 있으므로 위의 흔적 검사를 거침
    // (지금 청크가 버릴 종류면 여기부터 끝까지는 어차피 버리므로, 그 앞부분만 봄)
    if (end > b.length) return lost(drop ? i : b.length, !drop);
    // eXIf: EXIF, exIf·zxIf: 예전 프로그램(ImageMagick 등)이 쓰던 EXIF, tEXt·zTXt·iTXt: 글(XMP 포함), caBX: C2PA
    if (drop) {
      // 버리는 청크의 길이가 망가졌다면(모자라거나 넘치게) 그 뒤를 어긋나게 읽어, 남은 글·EXIF 내용을 그림 데이터로 착각해 남길 수 있음
      // → 확인값이 맞으면 경계가 맞음. 확인값이 틀렸거나(값만 잘못 적은 프로그램도 있음) 너무 커서 계산하지 않았으면,
      //   바로 뒤에서 온전한 청크가 시작할 때만 경계가 맞다고 봄. 아니면 거절
      if (!(len <= PNG_CRC_MAX && crcOk(b, i, end)) && !pngChunkAt(b, end)) return null;
      changed = true;
      scanFrom = end;
    } else {
      const checked = type !== 'IDAT' && type !== 'fdAT' && len <= PNG_CRC_MAX;
      if (checked && !crcOk(b, i, end)) return lost(b.length, true); // 어긋난 자리를 읽은 것일 수 있음
      out.keep(i, end);
      if (checked || PNG_KNOWN.has(type)) scanFrom = i + 8;
    }
    i = end;
    if (type === 'IEND') return i < b.length ? out.done() : changed ? out.done() : b; // 그림 끝 뒤에 덧붙은 내용은 버림
  }
  // 끝(IEND) 표시 없이 끝남: 잘렸거나, 길이가 망가진 청크가 끝 표시까지 삼킨 것일 수 있음 (남은 12바이트 미만의 조각 청크 머리는 버림)
  return lost(b.length, false);
}

// ---------- WebP ----------
function stripWebp(b) {
  if (ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 12) !== 'WEBP') return b;
  const out = collector(b);
  out.put(b.slice(0, 12)); // 전체 크기를 고쳐 써야 해서 사본
  let i = 12;
  let vp8x = null;
  let changed = false;
  // 파일 머리에 적힌 전체 크기(RIFF)까지만 청크로 읽음. 그 뒤에 덧붙은 내용은 버림 (JPEG·PNG 처럼)
  const riffSize = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  const limit = Math.min(b.length, 8 + riffSize + (riffSize & 1)); // 크기가 홀수면 끝의 채움 1바이트까지 (그 바이트를 빼고 적는 프로그램도 있음)
  if (limit < b.length) changed = true;
  while (i + 8 <= limit) {
    if (out.tooMany()) return null; // 청크가 비정상적으로 많음
    const fourcc = ascii(b, i, i + 4);
    const size = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > limit) return unsafe(b);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ' && fourcc !== 'C2PA' && fourcc !== 'META') { // C2PA: 콘텐츠 인증 정보, META: 아주 옛날 형식의 EXIF (촬영 위치 등이 들어 있을 수 있음)
      // VP8X(플래그를 고쳐야 함)만 복사, 나머지는 원본 조각을 그대로 씀
      if (fourcc === 'VP8X') { vp8x = b.slice(i, Math.min(end, limit)); out.put(vp8x); } else out.keep(i, Math.min(end, limit));
    } else {
      changed = true;
    }
    i = end;
  }
  if (!changed) return b;
  if (vp8x) vp8x[8] &= ~(0x08 | 0x04); // VP8X 플래그에서 EXIF·XMP 있음 표시 끄기
  const res = out.done();
  const riff = res.length - 8;
  res[4] = riff & 0xff; res[5] = (riff >> 8) & 0xff; res[6] = (riff >> 16) & 0xff; res[7] = (riff >>> 24) & 0xff;
  return res;
}

// ---------- GIF ----------
// 블록을 차례로 읽어, 응용 프로그램 확장(XMP·기타 정보)과 주석 확장을 버림. 움직이는 GIF 의 반복 설정(NETSCAPE2.0·ANIMEXTS1.0)은 남김.
// 끝 표시(3B) 뒤에 덧붙은 내용도 버림. 머리부터 읽지 못하면 unsafe (전체에서 메타데이터 표시를 찾아 있으면 거절)
function stripGif(b) {
  if (ascii(b, 0, 3) !== 'GIF' || b.length < 13) return unsafe(b);
  let subSteps = 0;
  const subBlocksEnd = (j) => { // 크기가 붙은 작은 블록들(0 크기 블록으로 끝남)의 끝 위치. 못 찾으면 -1, 비정상적으로 잘게 쪼개졌으면 -2
    for (;;) {
      if (j >= b.length) return -1;
      if (++subSteps > b.length / 64 + 100000) return -2; // 보통은 255바이트씩
      const n = b[j];
      j += 1 + n;
      if (n === 0) return j;
    }
  };
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1)); // 전체 색 목록
  if (i > b.length) return unsafe(b);
  const out = collector(b);
  out.keep(0, i);
  let changed = false;
  // 끝이 잘린 그림: 끝까지 남기되 메타데이터 표시가 보이면 거절. 주석 확장의 시작(21 FE)이 보이면 거기부터는 버림
  // (블록 끝 표시가 망가져 뒤의 주석을 그림 데이터로 읽었을 수 있음. 그림 데이터에 우연히 나온 것이라도 잘린 그림이 조금 더 짧아질 뿐)
  const cutImage = () => {
    if (hasMetaSign(b.subarray(i))) return null;
    let to = b.length;
    for (let k = b.indexOf(0x21, i); k >= 0 && k + 1 < b.length; k = b.indexOf(0x21, k + 1)) if (b[k + 1] === 0xfe) { to = k; break; }
    out.keep(i, to);
    return changed || to < b.length ? out.done() : b;
  };
  while (i < b.length) {
    if (out.tooMany()) return null; // 블록이 비정상적으로 많음
    const t = b[i];
    if (t === 0x3b) { // 끝
      out.keep(i, i + 1);
      return changed || i + 1 < b.length ? out.done() : b;
    }
    if (t === 0x2c) { // 그림 한 장: 머리 10바이트 (+ 그 그림의 색 목록) + LZW 최소 크기 1바이트 + 데이터 블록들
      let j = i + 10;
      if (j > b.length) return cutImage();
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 0x07) + 1));
      const end = subBlocksEnd(j + 1);
      if (end === -2) return null;
      if (end < 0) return cutImage();
      out.keep(i, end);
      i = end;
    } else if (t === 0x21) { // 확장
      const label = b[i + 1];
      const app = label === 0xff ? ascii(b, i + 3, i + 3 + Math.min(11, b[i + 2] || 0)) : '';
      // 남기는 것: 그래픽 제어(움직임)·글자 그림, 반복 설정(NETSCAPE2.0·ANIMEXTS1.0), 색 정보(ICC 색 프로필)
      // (그래픽 제어는 늘 4바이트 + 끝 표시. 모양이 다르면 끝 표시가 망가져 뒤의 주석까지 삼킨 것일 수 있으므로 버림)
      const keep = (label === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0) || label === 0x01 || (label === 0xff && (app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0' || app === 'ICCRGBG1012'));
      const end = subBlocksEnd(i + 2);
      if (end === -2) return null;
      if (end < 0) return out.done(); // 끝이 잘린 확장: 그림이 아니므로 버림
      if (keep) out.keep(i, end); else changed = true;
      i = end;
    } else {
      // 알 수 없는 바이트: 브라우저도 여기서 그림을 끝냄 → 여기까지만 남기고 뒤(주석 등이 숨어 있을 수 있음)는 버림
      return out.done();
    }
  }
  return changed ? out.done() : b; // 끝 표시 없이 끝남 (블록 경계에서 잘림)
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const r = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { r.set(p, o); o += p.length; }
  return r;
}

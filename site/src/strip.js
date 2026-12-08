// 업로드 이미지에서 위치 정보(GPS) 등 개인정보 메타데이터 제거
// 구조를 끝까지 읽지 못하면 메타데이터 표시가 보일 때 null(거절): 위치 정보가 남은 채 저장되지 않게
// 지울 것이 없으면 사본 없이 원본을 돌려줌 (Workers 메모리 한도 128MB)

export function stripMetadata(buf, ext) {
  try {
    if (ext === 'jpg') return stripJpeg(buf);
    if (ext === 'png') return stripPng(buf);
    if (ext === 'webp') return stripWebp(buf);
    // AVIF 는 지울 수 없으므로 Exif·XMP 가 있으면 거절
    if (ext === 'avif') return avifHasMeta(buf) ? null : buf;
    if (ext === 'gif') return stripGif(buf);
  } catch {
    return unsafe(buf);
  }
  return buf;
}

const META_SIGNS = ['Exif\0\0', 'EXIF', 'eXIf', 'exIf', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0']
  .map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const TAIL_SIGNS = [
  'Exif\0\0', 'http://ns.adobe.com/xap/1.0/', 'Photoshop 3.0', 'x:xmpmeta', 'exif:GPS', 'GPSLatitude', 'GPSLongitude',
].map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const AVIF_SIGNS = ['application/rdf+xml', 'http://ns.adobe.com/xap/1.0/']
  .map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
const INFE = Uint8Array.from('infe', (ch) => ch.charCodeAt(0));
function avifHasMeta(b) {
  const boxes = topBoxes(b);
  if (!boxes) return avifMetaIn(b);
  return boxes.some(([s, e, type]) => type !== 'mdat' && avifMetaIn(b.subarray(s, e)));
}
function topBoxes(b) {
  const out = [];
  for (let i = 0; i < b.length;) {
    if (i + 8 > b.length || out.length >= 1000) return null;
    let size = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    let head = 8;
    if (size === 1) {
      if (i + 16 > b.length) return null;
      size = (((b[i + 8] << 24) | (b[i + 9] << 16) | (b[i + 10] << 8) | b[i + 11]) >>> 0) * 2 ** 32
        + (((b[i + 12] << 24) | (b[i + 13] << 16) | (b[i + 14] << 8) | b[i + 15]) >>> 0);
      head = 16;
    } else if (size === 0) size = b.length - i;
    if (size < head || i + size > b.length) return null;
    out.push([i, i + size, ascii(b, i + 4, i + 8)]);
    i += size;
  }
  return out;
}
function avifMetaIn(b) {
  for (let i = b.indexOf(INFE[0]); i >= 0; i = b.indexOf(INFE[0], i + 1)) {
    if (b[i + 1] !== INFE[1] || b[i + 2] !== INFE[2] || b[i + 3] !== INFE[3]) continue;
    if (ascii(b, i + 4, i + 20).includes('Exif')) return true;
  }
  return hasMetaSign(b, AVIF_SIGNS);
}
function hasMetaSign(b, signs = META_SIGNS) {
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
const unsafe = (b) => (hasMetaSign(b) ? null : b);

const ascii = (b, s, e) => String.fromCharCode(...b.subarray(s, e));

// 이어 붙은 구간은 하나로 합쳐 기록 (일부러 잘게 쪼갠 파일에서 메모리가 넘치지 않게)
const MAX_PARTS = 5000;
const MAX_STEPS = 50000;
function collector(b) {
  const parts = [];
  let s = -1, e = -1, steps = 0;
  const flush = () => { if (s >= 0) parts.push(b.subarray(s, e)); s = e = -1; };
  return {
    keep(from, to) { if (from === e) e = to; else { flush(); s = from; e = to; } },
    put(arr) { flush(); parts.push(arr); },
    tooMany: () => parts.length > MAX_PARTS || ++steps > MAX_STEPS,
    done() { flush(); return concat(parts); },
  };
}

// ---------- JPEG ----------
// 화상 데이터(SOS) 사이에 낀 표식도 같은 규칙으로 처리 → 그 사이의 EXIF·XMP 도 지움
function stripJpeg(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return b;
  const out = collector(b);
  out.keep(0, 2);
  let changed = false;
  let i = 2;
  const scan = { steps: 0, rst: 0 };
  while (i + 2 <= b.length) {
    if (out.tooMany()) return null;
    if (b[i] !== 0xff) return unsafe(b);
    if (b[i + 1] === 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker === 0xd9) { // EOI 뒤 덧붙은 내용(모션 포토 영상 등)은 버림
      out.keep(i, i + 2);
      return changed || i + 2 < b.length ? out.done() : b;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.keep(i, i + 2); i += 2; continue;
    }
    if (i + 4 > b.length) return unsafe(b);
    const len = (b[i + 2] << 8) | b[i + 3];
    const end = i + 2 + len;
    if (len < 2 || end > b.length) return unsafe(b);
    const payload = b.subarray(i + 4, end);
    if (marker === 0xda) {
      const next = scanEnd(b, end, scan);
      if (next === -2) return null;
      if (next < 0) {
        // 끝 표시가 없으면 뒤에 글로 된 메타데이터가 있을 수 있어 표시가 보이면 거절
        if (hasMetaSign(b.subarray(end), TAIL_SIGNS)) return null;
        out.keep(i, b.length);
        return changed ? out.done() : b;
      }
      out.keep(i, next);
      i = next;
      continue;
    }
    if (marker === 0xe1 && (ascii(payload, 0, 5) === 'Exif\0'
      || (ascii(payload, 0, 4).toLowerCase() === 'exif' && payload[4] === 0 && payload[5] === 0
        && /^(II\*\0|MM\0\*)$/.test(ascii(payload, 6, 10))))) {
      const clean = b.slice(i, end);
      const r = removeExifGps(clean.subarray(4 + 6));
      if (r !== 0) changed = true;
      if (r >= 0) out.put(clean);
    } else if (marker === 0xe1 && ascii(payload, 0, 28) === 'http://ns.adobe.com/xap/1.0/') {
      changed = true;
    } else if (marker === 0xe1 && ascii(payload, 0, 34) === 'http://ns.adobe.com/xmp/extension/') {
      changed = true;
    } else if (marker === 0xed) {
      changed = true; // APP13 (Photoshop/IPTC)
    } else if (marker === 0xeb) {
      changed = true; // APP11 (C2PA)
    } else if (marker === 0xfe) {
      changed = true; // COM (주석)
    } else if (marker === 0xe1) {
      changed = true; // EXIF·XMP 가 아닌 APP1
    } else {
      out.keep(i, end);
    }
    i = end;
  }
  return unsafe(b);
}

// 화상 데이터 안의 FF 뒤에는 00·D0~D7 만 옴 → 그 밖이면 다음 표식
function scanEnd(b, j, scan) {
  for (;;) {
    j = b.indexOf(0xff, j);
    if (j < 0 || j + 1 >= b.length) return -1;
    const m = b[j + 1];
    if (m === 0x00) {
      if (++scan.steps > b.length / 64 + 50000) return -2;
      j += 2; continue;
    }
    if (m >= 0xd0 && m <= 0xd7) {
      if (++scan.rst > b.length / 3 + 50000) return -2;
      j += 2; continue;
    }
    return j;
  }
}

// GPS·미리보기(IFD1)·MakerNote·XMP/IPTC 값을 0으로 덮어씀. 1 지움, 0 없음, -1 이상함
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

  const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
  const where = (e) => {
    const len = (SIZE[u16(e + 2)] || 1) * u32(e + 4);
    return [len > 4 ? u32(e + 8) : e + 8, len];
  };
  const num = (e, i) => { const [base] = where(e); return u16(e + 2) === 3 ? u16(base + i * 2) : u32(base + i * 4); };
  // 머리말·IFD0·Exif 표와 겹치는 자리는 건드리지 않음 (깨진 파일이 사진 방향·촬영 정보를 지우지 않게)
  const keep = [[0, 8], [ifd0, ifd0 + 2 + n0 * 12 + 4]];
  const wipe = (off, len) => {
    if (!(len > 0 && off + len <= t.length) || keep.some(([a, b]) => off < b && off + len > a)) return false;
    t.fill(0, off, off + len); return true;
  };
  const tagIn = (at, n, tag) => {
    for (let k = 0; k < n; k++) if (u16(at + 2 + k * 12) === tag) return at + 2 + k * 12;
    return 0;
  };
  const exPtr = tagIn(ifd0, n0, 0x8769);
  const ex = exPtr ? u32(exPtr + 8) : 0;
  const nx = ex >= 8 && ex + 2 <= t.length ? u16(ex) : 0;
  const exOk = nx > 0 && ex + 2 + nx * 12 <= t.length;
  if (exOk) keep.push([ex, ex + 2 + nx * 12 + 4]);

  let found = 0;
  const gpsPtr = tagIn(ifd0, n0, 0x8825);
  // 둘 이상인 이상한 파일: 하나만 지우고 나머지를 남길 수 없으므로 EXIF 를 버림
  const many = (at, n, tag) => {
    let g = 0;
    for (let k = 0; k < n; k++) if (u16(at + 2 + k * 12) === tag) g++;
    return g > 1;
  };
  if (many(ifd0, n0, 0x8825) || many(ifd0, n0, 0x8769) || (exOk && many(ex, nx, 0x927c))) return -1;
  if (exOk && tagIn(ex, nx, 0x8825)) return -1;
  if (gpsPtr) {
    const gps = u32(gpsPtr + 8);
    if (gps + 2 > t.length) return -1;
    const n = u16(gps);
    if (gps + 2 + n * 12 + 4 > t.length) return -1;
    for (let j = 0; j < n; j++) {
      const [vo, vl] = where(gps + 2 + j * 12);
      if (vl > 4 && !wipe(vo, vl)) return -1;
    }
    if (!wipe(gps, 2 + n * 12 + 4)) return -1;
    found = 1;
  }
  // MakerNote: 미리보기·기기 일련번호가 있을 수 있어 지움
  const mn = exOk ? tagIn(ex, nx, 0x927c) : 0;
  if (mn) {
    const [mo, ml] = where(mn);
    if (ml > 4) {
      if (mo + ml > t.length) return -1;
      wipe(mo, ml);
    }
    found = 1;
  }
  // XMP·IPTC·Photoshop 값: 위치·작성자 정보가 있을 수 있어 지움
  for (const [at, n] of exOk ? [[ifd0, n0], [ex, nx]] : [[ifd0, n0]]) {
    for (let k = 0; k < n; k++) {
      const e = at + 2 + k * 12, tag = u16(e);
      if (tag !== 0x02bc && tag !== 0x83bb && tag !== 0x8649) continue;
      const [vo, vl] = where(e);
      if (vl > 4 && !wipe(vo, vl)) return -1;
      found = 1;
    }
  }
  // 미리보기(IFD1): 자르기 전 원본 모습이 남아 있을 수 있어 지움
  const nextAt = ifd0 + 2 + n0 * 12;
  const ifd1 = nextAt + 4 <= t.length ? u32(nextAt) : 0;
  if (ifd1) {
    if (!(ifd1 >= 8 && ifd1 + 2 <= t.length)) return -1;
    const n1 = u16(ifd1);
    const end1 = ifd1 + 2 + n1 * 12 + 4;
    if (end1 > t.length || keep.some(([a, b]) => ifd1 < b && end1 > a)) return -1;
    if (tagIn(ifd1, n1, 0x8825) || tagIn(ifd1, n1, 0x8769)) return -1;
    if (u32(end1 - 4) !== 0) return -1;
    if (n1) {
      const jpg = tagIn(ifd1, n1, 0x0201), jlen = tagIn(ifd1, n1, 0x0202);
      if (jpg && !(jlen && wipe(u32(jpg + 8), num(jlen, 0)))) return -1;
      const strips = tagIn(ifd1, n1, 0x0111), counts = tagIn(ifd1, n1, 0x0117);
      if (strips || counts) {
        if (!strips || !counts) return -1;
        const n = u32(strips + 4);
        if (n !== u32(counts + 4) || n > 4096) return -1;
        const [sb, sl] = where(strips), [cb, cl] = where(counts);
        if (!(sb + sl <= t.length && cb + cl <= t.length)) return -1;
        for (let k = 0; k < n; k++) if (!wipe(num(strips, k), num(counts, k))) return -1;
      }
      for (let k = 0; k < n1; k++) { const [vo, vl] = where(ifd1 + 2 + k * 12); if (vl > 4) wipe(vo, vl); }
      wipe(ifd1, end1 - ifd1);
    }
    t.fill(0, nextAt, nextAt + 4);
    found = 1;
  }
  return found;
}

// ---------- PNG ----------
const PNG_DROP = new Set(['eXIf', 'exIf', 'zxIf', 'tEXt', 'zTXt', 'iTXt', 'caBX', 'tIME']); // caBX: C2PA, tIME: 저장 시각
const PNG_AHEAD = ['eXIf', 'exIf', 'zxIf', 'tEXt', 'zTXt', 'iTXt', 'caBX']
  .map((x) => Uint8Array.from(x, (ch) => ch.charCodeAt(0)));
function pngDropAhead(b, from, to = b.length) {
  for (const sig of PNG_AHEAD) {
    for (let k = b.indexOf(sig[0], Math.max(from, 4)); k >= 0 && k < to; k = b.indexOf(sig[0], k + 1)) {
      if (b[k + 1] !== sig[1] || b[k + 2] !== sig[2] || b[k + 3] !== sig[3]) continue;
      const len = ((b[k - 4] << 24) | (b[k - 3] << 16) | (b[k - 2] << 8) | b[k - 1]) >>> 0;
      if (len <= 0x1000000 && k + 4 + len <= b.length + 4) return true;
    }
  }
  return false;
}
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crcOk(b, i, end) {
  let c = 0xffffffff;
  for (let k = i + 4; k < end - 4; k++) c = CRC_TABLE[(c ^ b[k]) & 0xff] ^ (c >>> 8);
  return ((c ^ 0xffffffff) >>> 0)
    === (((b[end - 4] << 24) | (b[end - 3] << 16) | (b[end - 2] << 8) | b[end - 1]) >>> 0);
}
const PNG_KNOWN = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'cICP', 'mDCV', 'cLLI',
  'bKGD', 'hIST', 'pHYs', 'sPLT', 'acTL', 'fcTL', 'fdAT', 'oFFs', 'pCAL', 'sCAL', 'sTER', 'gIFg', 'dSIG',
]);
const PNG_CRC_MAX = 256 * 1024; // 큰 청크는 확인값 계산 안 함 (무료 요금제 CPU 10ms)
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
  // 길이가 망가진 청크 뒤는 어긋나게 읽었을 수 있어, 여기부터 글·EXIF 흔적을 찾음
  let scanFrom = 8;
  const lost = (scanTo, keepRest) => {
    if (pngDropAhead(b, scanFrom, scanTo) || hasMetaSign(b.subarray(scanFrom, scanTo), TAIL_SIGNS)) return null;
    if (keepRest) out.keep(i, b.length); else changed = true;
    return changed ? out.done() : b;
  };
  while (i + 12 <= b.length) {
    if (out.tooMany()) return null;
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const end = i + 12 + len;
    const type = b[i + 4] === 0x49 && b[i + 5] === 0x44
      ? (b[i + 6] === 0x41 ? 'IDAT' : 'ID??')
      : ascii(b, i + 4, i + 8);
    const drop = PNG_DROP.has(type);
    if (end > b.length) return lost(drop ? i : b.length, !drop);
    // eXIf·exIf·zxIf: EXIF, tEXt·zTXt·iTXt: 글(XMP 포함), caBX: C2PA
    if (drop) {
      // 버리는 청크의 경계가 확실할 때만 진행, 아니면 거절 (남은 메타데이터를 그림으로 착각하지 않게)
      if (!(len <= PNG_CRC_MAX && crcOk(b, i, end)) && !pngChunkAt(b, end)) return null;
      changed = true;
      scanFrom = end;
    } else {
      const checked = type !== 'IDAT' && type !== 'fdAT' && len <= PNG_CRC_MAX;
      if (checked && !crcOk(b, i, end)) return lost(b.length, true);
      out.keep(i, end);
      if (checked || PNG_KNOWN.has(type)) scanFrom = i + 8;
    }
    i = end;
    if (type === 'IEND') return i < b.length ? out.done() : changed ? out.done() : b;
  }
  return lost(b.length, false);
}

// ---------- WebP ----------
function stripWebp(b) {
  if (ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 12) !== 'WEBP') return b;
  const out = collector(b);
  out.put(b.slice(0, 12));
  let i = 12;
  let vp8x = null;
  let changed = false;
  const riffSize = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  const limit = Math.min(b.length, 8 + riffSize + (riffSize & 1));
  if (limit < b.length) changed = true;
  while (i + 8 <= limit) {
    if (out.tooMany()) return null;
    const fourcc = ascii(b, i, i + 4);
    const size = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + size + (size & 1);
    if (i + 8 + size > limit) return unsafe(b);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ' && fourcc !== 'C2PA' && fourcc !== 'META') { // C2PA, META(옛 EXIF)
      if (fourcc === 'VP8X') { vp8x = b.slice(i, Math.min(end, limit)); out.put(vp8x); }
      else out.keep(i, Math.min(end, limit));
    } else {
      changed = true;
    }
    i = end;
  }
  if (!changed) return b;
  if (vp8x) vp8x[8] &= ~(0x08 | 0x04); // VP8X 플래그의 EXIF·XMP 표시 끄기
  const res = out.done();
  const riff = res.length - 8;
  res[4] = riff & 0xff; res[5] = (riff >> 8) & 0xff; res[6] = (riff >> 16) & 0xff; res[7] = (riff >>> 24) & 0xff;
  return res;
}

// ---------- GIF ----------
// 응용 프로그램·주석 확장은 버리고 반복 설정(NETSCAPE2.0 등)은 남김. 끝(3B) 뒤는 버림
function stripGif(b) {
  if (ascii(b, 0, 3) !== 'GIF' || b.length < 13) return unsafe(b);
  let subSteps = 0;
  const subBlocksEnd = (j) => {
    for (;;) {
      if (j >= b.length) return -1;
      if (++subSteps > b.length / 64 + 100000) return -2;
      const n = b[j];
      j += 1 + n;
      if (n === 0) return j;
    }
  };
  let i = 13;
  if (b[10] & 0x80) i += 3 * (1 << ((b[10] & 0x07) + 1));
  if (i > b.length) return unsafe(b);
  const out = collector(b);
  out.keep(0, i);
  let changed = false;
  const cutImage = () => {
    if (hasMetaSign(b.subarray(i))) return null;
    let to = b.length;
    for (let k = b.indexOf(0x21, i); k >= 0 && k + 1 < b.length; k = b.indexOf(0x21, k + 1))
      if (b[k + 1] === 0xfe) { to = k; break; }
    out.keep(i, to);
    return changed || to < b.length ? out.done() : b;
  };
  while (i < b.length) {
    if (out.tooMany()) return null;
    const t = b[i];
    if (t === 0x3b) {
      out.keep(i, i + 1);
      return changed || i + 1 < b.length ? out.done() : b;
    }
    if (t === 0x2c) {
      let j = i + 10;
      if (j > b.length) return cutImage();
      if (b[i + 9] & 0x80) j += 3 * (1 << ((b[i + 9] & 0x07) + 1));
      const end = subBlocksEnd(j + 1);
      if (end === -2) return null;
      if (end < 0) return cutImage();
      out.keep(i, end);
      i = end;
    } else if (t === 0x21) {
      const label = b[i + 1];
      const app = label === 0xff ? ascii(b, i + 3, i + 3 + Math.min(11, b[i + 2] || 0)) : '';
      // 모양이 다른 그래픽 제어는 뒤의 주석을 삼켰을 수 있어 버림
      const keep = (label === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0)
        || label === 0x01
        || (label === 0xff && (app === 'NETSCAPE2.0' || app === 'ANIMEXTS1.0' || app === 'ICCRGBG1012'));
      const end = subBlocksEnd(i + 2);
      if (end === -2) return null;
      if (end < 0) return out.done();
      if (keep) out.keep(i, end); else changed = true;
      i = end;
    } else {
      // 알 수 없는 바이트: 뒤에 주석 등이 숨어 있을 수 있어 여기까지만 남김
      return out.done();
    }
  }
  return changed ? out.done() : b;
}

function concat(parts) {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const r = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { r.set(p, o); o += p.length; }
  return r;
}

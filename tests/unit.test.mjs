// 단위 시험: 사진 메타데이터 지우기(strip.js), 설정 값(config.js), 글자 처리(lib.js), 릴리스 서명·파일 목록·설명(release.js),
//           업데이트 설정·오류 기록·설치 SQL, 서명 도구의 커밋 준비(tools/sign-config.mjs)
// 실행: tests 폴더에서 `node --test`
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { stripMetadata } from '../site/src/strip.js';
import { siteConfig, POSTS_PER_PAGE, MAX_UPLOAD_MB, SESSION_DAYS } from '../site/src/config.js';
import { plainText, firstImageSrc, excerpt, h, normColor } from '../site/src/lib.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const sha = (b) => createHash('sha256').update(b).digest('hex');
// PNG 청크 만들기 (길이 + 이름 + 데이터 + 확인값 CRC-32)
import { crc32 } from 'node:zlib';
const pngChunk = (type, data) => {
  const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b;
};
// 시험 중 만든 임시 폴더는 끝나면 지움
import { mkdtempSync as mkdtempRaw, rmSync } from 'node:fs';
const madeDirs = [];
const tempDir = (prefix) => { const d = mkdtempRaw(prefix); madeDirs.push(d); return d; };
process.on('exit', () => { for (const d of madeDirs) try { rmSync(d, { recursive: true, force: true }); } catch {} });

test('지울 정보가 없는 사진은 사본 없이 원본을 그대로 돌려줌', () => {
  for (const [f, ext] of [['clean.jpg', 'jpg'], ['exif_nogps.jpg', 'jpg'], ['clean.png', 'png'], ['clean.webp', 'webp']]) {
    const b = fixture(f);
    assert.equal(stripMetadata(b, ext), b, f);
  }
});

test('XMP(JPEG)·텍스트 청크(PNG)는 통째로 지움 → 깨끗한 사진과 같아짐', () => {
  assert.equal(sha(stripMetadata(fixture('xmp.jpg'), 'jpg')), sha(fixture('clean.jpg')));
  assert.equal(sha(stripMetadata(fixture('text.png'), 'png')), sha(fixture('clean.png')));
});

test('GPS 가 든 JPEG: 크기는 같고 GPS 부분만 0 으로 지움 (회전 정보 등은 남김)', () => {
  const b = fixture('gps.jpg');
  const out = stripMetadata(b, 'jpg');
  assert.notEqual(out, b);
  assert.equal(out.length, b.length);
  // 검증해 둔 결과와 같아야 함 (Pillow 로 GPS 가 사라지고 사진이 정상으로 열리는 것을 확인한 결과)
  assert.equal(sha(out).slice(0, 16), '5dd03e6720519384');
});

test('EXIF 가 든 WebP: EXIF 청크를 지우고 VP8X 플래그·RIFF 크기를 고침', () => {
  const out = stripMetadata(fixture('exif.webp'), 'webp');
  assert.equal(sha(out).slice(0, 16), '3662b339e321224f');
  const riff = out[4] | (out[5] << 8) | (out[6] << 16) | (out[7] << 24);
  assert.equal(riff, out.length - 8);
  assert.ok(!Buffer.from(out).includes(Buffer.from('EXIF')));
});

test('구조가 이상한 파일은 손대지 않음 (메타데이터 표시가 없을 때)', () => {
  const junk = new Uint8Array([0xff, 0xd8, 0x00, 0x01, 0x02, 0x03]);
  assert.equal(stripMetadata(junk, 'jpg'), junk);
});

test('표식 앞 채움 바이트(FF FF)가 있는 JPEG 도 GPS 를 지움', () => {
  const b = fixture('gps.jpg');
  const padded = new Uint8Array(b.length + 3);
  padded.set(b.subarray(0, 2)); padded.set([0xff, 0xff, 0xff], 2); padded.set(b.subarray(2), 5); // SOI 뒤에 채움 바이트 3개
  assert.equal(sha(stripMetadata(padded, 'jpg')), sha(stripMetadata(b, 'jpg')));
});

test('구조를 읽지 못했는데 EXIF 가 들어 있으면 null (업로드 거절 → 위치 정보가 남은 채 저장되지 않게)', () => {
  const b = new Uint8Array(fixture('gps.jpg'));
  // 첫 블록(APP1·EXIF)의 길이를 파일보다 크게 망가뜨림
  let i = 2; while (b[i + 1] !== 0xe1) i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  b[i + 2] = 0xff; b[i + 3] = 0xff;
  const cut = b.subarray(0, i + 2000);
  assert.equal(stripMetadata(cut, 'jpg'), null);
});

test('점진적(progressive) JPEG 도 그대로 둠 (화상 데이터 사이의 표식을 건너뛰고 끝을 찾음)', () => {
  const b = fixture('progressive.jpg');
  assert.equal(stripMetadata(b, 'jpg'), b);
});

test('그림 끝 뒤에 덧붙은 내용(모션 포토·두 번째 사진 등)은 잘라 냄 — 거기 든 위치 정보까지 사라짐', () => {
  const join = (x, y) => { const r = new Uint8Array(x.length + y.length); r.set(x); r.set(y, x.length); return r; };
  const jpg = fixture('clean.jpg');
  assert.equal(sha(stripMetadata(join(jpg, fixture('gps.jpg')), 'jpg')), sha(jpg)); // 뒤에 GPS 든 사진이 붙은 JPEG
  const png = fixture('clean.png');
  assert.equal(sha(stripMetadata(join(png, fixture('gps.jpg')), 'png')), sha(png));
});

test('GIF: 응용 프로그램 확장(XMP 등)·주석은 지우고, 움직이는 GIF 반복 설정은 남김', () => {
  const gif = Uint8Array.from(Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAACAkQBADs=', 'base64')); // 1×1 GIF
  assert.equal(stripMetadata(gif, 'gif'), gif); // 지울 것이 없으면 그대로
  const head = Buffer.from(gif.subarray(0, 13)), rest = Buffer.from(gif.subarray(13));
  const ext = (label, data) => Buffer.concat([Buffer.from([0x21, label]), ...data.map((d) => Buffer.concat([Buffer.from([d.length]), Buffer.from(d, 'latin1')])), Buffer.from([0])]);
  const loop = ext(0xff, ['NETSCAPE2.0', '\x01\x00\x00']);
  const xmp = ext(0xff, ['XMP DataXMP', '<x:xmpmeta xmlns:x="adobe:ns:meta/">http://ns.adobe.com/xap/1.0/ GPS</x:xmpmeta>']);
  const com = ext(0xfe, ['위치 메모']);
  const out = stripMetadata(new Uint8Array(Buffer.concat([head, loop, xmp, com, rest, Buffer.from('뒤에 덧붙은 내용')])), 'gif');
  assert.equal(sha(out), sha(Buffer.concat([head, loop, rest])));
});

test('JPEG: 점진적 JPEG 의 화상 데이터 사이에 끼워 넣은 XMP 도 지움', () => {
  const prog = fixture('progressive.jpg');
  let i = 2; while (prog[i + 1] !== 0xda) i += 2 + ((prog[i + 2] << 8) | prog[i + 3]);
  let j = prog.indexOf(0xff, i + 2 + ((prog[i + 2] << 8) | prog[i + 3]));
  while (prog[j + 1] === 0x00 || (prog[j + 1] >= 0xd0 && prog[j + 1] <= 0xd7)) j = prog.indexOf(0xff, j + 2);
  const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>', 'latin1');
  const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255]), xmp]);
  const crafted = Buffer.concat([Buffer.from(prog.subarray(0, j)), seg, Buffer.from(prog.subarray(j))]);
  assert.equal(sha(stripMetadata(new Uint8Array(crafted), 'jpg')), sha(prog));
});

test('JPEG: APP11(C2PA 콘텐츠 인증 정보) 지움, 끝 표시가 없는 잘린 사진은 거절하지 않음', () => {
  const b = fixture('clean.jpg');
  const app11 = Buffer.concat([Buffer.from([0xff, 0xeb, 0x00, 0x08]), Buffer.from('JPc2pa', 'latin1')]);
  const withApp11 = Buffer.concat([Buffer.from(b.subarray(0, 2)), app11, Buffer.from(b.subarray(2))]);
  assert.equal(sha(stripMetadata(new Uint8Array(withApp11), 'jpg')), sha(b));
  const ex = fixture('exif_nogps.jpg');
  const cut = ex.subarray(0, ex.length - 2); // 끝 표시(EOI) 없음
  assert.equal(stripMetadata(cut, 'jpg'), cut);
});

test('PNG: 예전 프로그램이 쓰던 exIf 청크도 지움', () => {
  const png = fixture('clean.png');
  const chunk = pngChunk('exIf', Buffer.from('Exif GPS', 'latin1'));
  const withExif = Buffer.concat([Buffer.from(png.subarray(0, 33)), chunk, Buffer.from(png.subarray(33))]); // IHDR(8+25) 뒤
  assert.equal(sha(stripMetadata(new Uint8Array(withExif), 'png')), sha(png));
});

test('AVIF: 위치 정보(Exif 항목)가 파일 뒤쪽에 있어도 거절, 사진 데이터 속 우연한 "Exif" 글자는 오인하지 않음', () => {
  const avif = (extra) => { const b = new Uint8Array(1024 * 1024); b.set(Buffer.from('ftypavif', 'latin1'), 4); extra(b); return b; };
  // 항목 목록(infe 상자: 'infe' + 버전·표시 4 + 번호 2 + 보호 2 + 종류 'Exif')이 사진 데이터 뒤(900KB)에 있는 경우
  const late = avif((b) => b.set(Buffer.concat([Buffer.from('infe', 'latin1'), Buffer.from([2, 0, 0, 0, 0, 2, 0, 0]), Buffer.from('Exif', 'latin1')]), 900 * 1024));
  assert.ok(stripMetadata(late, 'avif') === null);
  const xmp = avif((b) => b.set(Buffer.from('application/rdf+xml', 'latin1'), 900 * 1024));
  assert.ok(stripMetadata(xmp, 'avif') === null);
  const clean = avif((b) => b.set(Buffer.from('Exif', 'latin1'), 900 * 1024)); // 압축된 사진 데이터에 우연히 생긴 글자
  assert.ok(stripMetadata(clean, 'avif') === clean);
});

test('구조를 끝까지 읽지 못한 파일은 전체에서 메타데이터 표시를 찾음 (256KB 너머의 XMP 도)', () => {
  // 끝 표시가 없는 큰 GIF: 앞부분은 그림, 300KB 뒤에 XMP
  const gif = Buffer.alloc(400 * 1024);
  Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAACAkQBADs=', 'base64').subarray(0, 13).copy(gif); // 머리만
  gif[13] = 0x2c; // 그림 시작인데 데이터가 이상함 → 구조를 읽지 못함
  Buffer.from('http://ns.adobe.com/xap/1.0/', 'latin1').copy(gif, 300 * 1024);
  // GIF 는 알 수 없는 바이트에서 읽기를 멈추고 그 뒤를 버림 (브라우저도 거기서 그림을 끝냄) → XMP 가 남지 않음
  const g = stripMetadata(new Uint8Array(gif), 'gif');
  assert.ok(g === null || (g.length < 1024 && !Buffer.from(g).includes(Buffer.from('ns.adobe.com'))));
});

test('서명 도구(tools)의 wrangler·esbuild·hash-wasm 등 묶는 도구 버전이 사이트(site)와 같음 — 다르면 서명할 때 서버 코드 지문이 달라짐', () => {
  const lock = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8')).packages;
  const site = lock('../site/package-lock.json'), tools = lock('../tools/package-lock.json');
  for (const name of ['wrangler', 'esbuild', 'hash-wasm', 'unenv', '@cloudflare/unenv-preset', 'workerd']) {
    assert.ok(site[`node_modules/${name}`]?.version, name + ' (사이트에 없음)');
    assert.equal(tools[`node_modules/${name}`]?.version, site[`node_modules/${name}`]?.version, name);
  }
  // 그 밖에 두 쪽에 다 있는 패키지도 모두 같은 버전 (묶을 때 쓰일 수 있는 것: path-to-regexp 등)
  const shared = Object.keys(tools).filter((k) => k.startsWith('node_modules/') && site[k]);
  assert.ok(shared.length > 20, String(shared.length));
  for (const k of shared) assert.equal(tools[k].version, site[k].version, k);
});

test('서명 도구: 필요한 일반 파일만 새 폴더로 복사하고 최소 설정을 만듦 — build 가 어떤 모양이든 들어가지 않음, 바로가기는 거부', async () => {
  const { prepareBuildDir, BUILD_CONFIG, safeText } = await import('../tools/sign-config.mjs');
  const { mkdirSync, writeFileSync, readFileSync: rf, existsSync, symlinkSync } = await import('node:fs');
  const make = (toml, extra = {}) => {
    const top = tempDir(join(tmpdir(), 'sign-')); const site = join(top, 'site');
    mkdirSync(join(site, 'src', 'sub'), { recursive: true }); mkdirSync(join(site, 'public', 'assets'), { recursive: true });
    writeFileSync(join(site, 'wrangler.toml'), toml);
    writeFileSync(join(site, 'src', 'worker.js'), 'export default {}'); writeFileSync(join(site, 'src', 'sub', 'a.js'), '1');
    writeFileSync(join(site, 'public', 'assets', 'x.css'), 'a{}');
    for (const [n, v] of Object.entries(extra)) writeFileSync(join(n.startsWith('top/') ? top : site, n.replace(/^top\//, '')), v);
    return { top, site, dest: join(top, 'build') };
  };
  const base = 'name = "site"\nmain = "src/worker.js"\ncompatibility_date = "2026-11-01"\n';
  for (const evil of ["['build']\ncommand = 'x'", '[build]\ncommand = "x"', 'build.command = "x"', '[ "build" ]\ncommand="x"', "[env.a.'build']\ncommand='x'"]) {
    const { top, dest } = make(base + evil + '\n');
    assert.deepEqual(prepareBuildDir(top, dest), { config: BUILD_CONFIG, compat: '2026-11-01' });
    const made = rf(join(dest, BUILD_CONFIG), 'utf8');
    assert.ok(!/build/i.test(made) && made.includes('main = "src/worker.js"') && made.includes('compatibility_date = "2026-11-01"'), evil);
    assert.equal(rf(join(dest, 'src', 'sub', 'a.js'), 'utf8'), '1');
    assert.equal(rf(join(dest, 'public', 'assets', 'x.css'), 'utf8'), 'a{}');
  }
  // 다른 설정·환경 변수 파일은 복사되지 않음 (새 폴더에는 src·public·최소 설정만)
  {
    const { top, dest } = make(base, { 'wrangler.json': '{}', '.env': 'X=1', '.dev.vars': 'X=1', 'package.json': '{}', 'top/wrangler.json': '{}' });
    prepareBuildDir(top, dest);
    for (const n of ['wrangler.json', 'wrangler.toml', '.env', '.dev.vars', 'package.json']) assert.ok(!existsSync(join(dest, n)), n);
  }
  for (const bad of ['main = "../evil.js"', 'main = "src/a b.js"', 'main = "/etc/x.js"']) {
    const { top, dest } = make(bad + '\ncompatibility_date = "2026-11-01"\n');
    assert.throws(() => prepareBuildDir(top, dest), /시작 파일/, bad);
  }
  // 바로가기: 어디에 있든(파일·폴더·wrangler.toml·src 자체) 거부하고, 가리키는 곳은 건드리지 않음
  const outside = tempDir(join(tmpdir(), 'victim-')); writeFileSync(join(outside, 'key.pem'), 'SECRET');
  const links = [
    [(s) => symlinkSync(join(outside, 'key.pem'), join(s, 'public', 'assets', 'k.pem')), /바로가기/],
    [(s) => symlinkSync(outside, join(s, 'src', 'dir')), /바로가기/],
    [(s) => symlinkSync(outside, join(s, 'public', '.wrangler')), /바로가기/],
  ];
  for (const [i, [mk, re]] of links.entries()) {
    const { top, site, dest } = make(base); mk(site);
    assert.throws(() => prepareBuildDir(top, dest), re, String(i));
  }
  {
    const { top, site, dest } = make(base);
    rmSync(join(site, 'wrangler.toml')); writeFileSync(join(outside, 'w.toml'), base); symlinkSync(join(outside, 'w.toml'), join(site, 'wrangler.toml'));
    assert.throws(() => prepareBuildDir(top, dest), /일반 파일이 아닙니다/);
    const t2 = make(base); rmSync(join(t2.site, 'src'), { recursive: true }); symlinkSync(outside, join(t2.site, 'src'));
    assert.throws(() => prepareBuildDir(t2.top, t2.dest), /일반 폴더가 아닙니다/);
    // 설정 파일 이름의 바로가기가 미리 있어도 따라가 덮어쓰지 않음 (wx)
    const t3 = make(base); mkdirSync(t3.dest); symlinkSync(join(outside, 'key.pem'), join(t3.dest, BUILD_CONFIG));
    assert.throws(() => prepareBuildDir(t3.top, t3.dest));
  }
  assert.equal(rf(join(outside, 'key.pem'), 'utf8'), 'SECRET');
  // 화면에 찍는 글자: 터미널 제어 문자·글자 방향 문자를 지움
  assert.equal(safeText('a\x1b[2K\r✓ b‮c\n'), 'a?[2K?✓ b?c?');
  assert.equal(safeText('a\nb\x1b', true), 'a\nb?');
  assert.equal(safeText('a\u3164\u3164\u2800b\uffa0'), 'a???b?'); // 자리만 차지하는 보이지 않는 글자(한글 채움 등)
  assert.equal(safeText('a\u0336b\u{e0041}c ⚠️'), 'a?b?c ⚠️'); // 글자 꾸밈 표시·태그 문자 (그림 문자 ⚠️ 는 그대로)
  assert.equal(safeText('a\u20d0b\u1ab0c\u{1d173}d'), 'a?b?c?d'); // 결합 기호·음악 서식 문자 등 모두
});

test('파일 목록: 같은 파일이 두 번 있으면 거부', async () => {
  const { checkManifest } = await import('../site/src/release.js');
  const a = { path: '/assets/a.js', sha256: 'a'.repeat(64), size: 1 };
  const m = { version: '1.0.0', commit: 'b'.repeat(40), worker: { file: 'worker.js', sha256: 'c'.repeat(64) }, assets: [a, { ...a }] };
  assert.match(checkManifest(m), /두 번/);
  assert.equal(checkManifest({ ...m, assets: [a, { ...a, path: '/assets/b.js' }] }), '');
});

test('siteConfig: 기본값, wrangler.toml [vars] 우선, 범위 제한', () => {
  const d = siteConfig({});
  assert.deepEqual(d, { canonicalHost: '', postsPerPage: POSTS_PER_PAGE, maxUploadMb: MAX_UPLOAD_MB, sessionDays: SESSION_DAYS });
  const v = siteConfig({ CANONICAL_HOST: ' myblog.com ', POSTS_PER_PAGE: '5', MAX_UPLOAD_MB: '15', SESSION_DAYS: '30' });
  assert.deepEqual(v, { canonicalHost: 'myblog.com', postsPerPage: 5, maxUploadMb: 15, sessionDays: 30 });
  // 내 도메인: https:// · 끝의 / · 경로 · 공백은 지우고 주소만
  for (const v of ['https://MyBlog.com/', ' http://myblog.com/path?x=1 ', 'myblog.com', 'myblog.com/']) assert.equal(siteConfig({ CANONICAL_HOST: v }).canonicalHost, 'myblog.com', v);
  const clamp = siteConfig({ POSTS_PER_PAGE: '0', MAX_UPLOAD_MB: '100', SESSION_DAYS: 'abc' });
  assert.equal(clamp.postsPerPage, 1);
  assert.equal(clamp.maxUploadMb, 20); // Workers 메모리 한도 때문에 20MB 넘게는 안 됨
  assert.equal(clamp.sessionDays, SESSION_DAYS);
  // config.js 에 직접 적은 값도 같은 범위로 맞춤 (예: 사진 최대 용량 40 → 20)
  const base = { CANONICAL_HOST: 'a.com', POSTS_PER_PAGE: 500, MAX_UPLOAD_MB: 40, SESSION_DAYS: 0 };
  assert.deepEqual(siteConfig({}, base), { canonicalHost: 'a.com', postsPerPage: 100, maxUploadMb: 20, sessionDays: 1 });
  assert.equal(siteConfig({ MAX_UPLOAD_MB: 'abc' }, base).maxUploadMb, 20); // [vars] 값이 숫자가 아니면 config.js 값(범위 적용)
  assert.equal(siteConfig({}, { ...base, POSTS_PER_PAGE: 'x' }).postsPerPage, 10); // 둘 다 숫자가 아니면 기본값
});

test('스포일러: 요약문·검색 글자에는 막대만, 가린 사진은 썸네일로 안 고름', () => {
  assert.equal(plainText('<p>앞 <span class="spoiler">비밀 <b>굵게</b></span> 뒤</p>'), '앞 ■■■■■ 뒤');
  assert.equal(plainText('<span class=spoiler>A</span> <span class="x spoiler">B <span class="spoiler">C</span> D</span> 끝'), '■■■■■ ■■■■■ 끝');
  assert.equal(plainText('<span title="a>b" class="spoiler">숨김</span>보임'), '■■■■■ 보임');
  assert.equal(plainText('<span class="spoiler">닫는 태그 없음 <p>계속'), '■■■■■');
  assert.equal(plainText('<span class="spoilers">보임</span>'), '보임');
  assert.equal(firstImageSrc('<span class="spoiler"><img src="/b.png"></span><img src="/a.png">'), '/a.png');
  // 닫히지 않은 <span 이 많아도 느려지지 않음 (글 볼 때마다 돎)
  const t0 = performance.now(); firstImageSrc('<span '.repeat(100000));
  assert.ok(performance.now() - t0 < 300, String(performance.now() - t0));
});

test('닫히지 않은 < 가 많은 글도 태그 지우기가 느려지지 않음 (요약문·글자 수·글 보기)', async () => {
  const { renderContent, stripTags } = await import('../site/src/lib.js');
  const { countChars } = await import('../site/src/novel.js');
  assert.equal(stripTags('a<b>c<d'), 'ac<d');
  const big = '<span x '.repeat(2000) + 'a'.repeat(1000000);
  for (const [name, f] of [['plainText', plainText], ['renderContent', renderContent], ['countChars', countChars]]) {
    const t0 = performance.now(); f(big);
    assert.ok(performance.now() - t0 < 500, name + ' ' + Math.round(performance.now() - t0) + 'ms');
  }
});

test('이미지 묶음 비율: 2열·3열 묶음에만 폭을 붙이고, 묶음이 없는 글은 그대로', async () => {
  const { renderContent } = await import('../site/src/lib.js');
  const I = (n, w, h, more = '') => `<img src="/${n}.png" width="${w}" height="${h}"${more} alt="">`;
  const strip = (s) => s.replace(/ loading="lazy" decoding="async"/g, '');
  for (const same of [`<p>${I('a', 1500, 1000)}</p>`, `<div class="img-group webtoon">${I('a', 900, 900)}</div>`, `<div class="my-img-group cols-2">${I('a', 900, 900)}</div>`,
    `<div class="img-group cols-2">${I('a', 900, 900)}<p>글</p></div>`, '<div class="img-group cols-2"><img src="/a.png"><img src="/b.png"></div>', `<div class="img-group cols-2">${I('a', 1500, 1000)}`]) assert.equal(strip(renderContent(same)), same);
  const two = strip(renderContent(`<div class="img-group cols-2">${I('a', 1500, 1000)}${I('b', 1000, 1500)}</div>`));
  assert.ok(two.startsWith('<div data-fit class="img-group cols-2"><img style="--w:calc((100% - 6px) * 0.69231 - .02px);--m:0px;'), two);
  // 사진에 직접 넣은 style 은 뒤에 이어 붙이고, 그 안의 따옴표로 태그를 벗어나지 못함
  const own = strip(renderContent(`<div class="img-group cols-2">${I('a', 9, 9)}${I('b', 9, 9)}${I('c', 9, 9, ` style='color:red;"x'`)}</div><div class="img-group cols-2">${I('d', 9, 9)}${I('e', 9, 9)}${I('f', 9, 9)}${I('g', 9, 9, ` style='color:red;"x'`)}</div>`));
  assert.equal((own.match(/;color:red;&quot;x"/g) || []).length, 2, own);
  // 닫히지 않은 태그가 많아도 느려지지 않음
  const open = '<div class="img-group cols-2">';
  for (const s of [open.repeat(20000), (open + '<img src="/a.png" width="9" height="9">').repeat(10000), '<div '.repeat(100000)]) {
    const t0 = performance.now(); renderContent(s); assert.ok(performance.now() - t0 < 500, Math.round(performance.now() - t0) + 'ms');
  }
});

test('plainText·excerpt: 태그·유튜브 표시를 빼고 글자만', () => {
  assert.equal(plainText('<p>안녕&nbsp;<b>하세요</b></p><p>#https://youtu.be/abcdefghijk</p><span style="color:red">끝</span>'), '안녕 하세요 끝');
  assert.equal(excerpt('가'.repeat(5), 3), '가가가…');
  assert.equal(excerpt('짧음', 10), '짧음');
});

test('h: HTML 이스케이프', () => {
  assert.equal(h(`<script>"x"&'y'</script>`), '&lt;script&gt;&quot;x&quot;&amp;&#039;y&#039;&lt;/script&gt;');
});

test('normColor: 색상 코드 정리', () => {
  assert.equal(normColor('#7044C4'), '#7044c4');
  assert.equal(normColor('74c'), '#7744cc');
  assert.equal(normColor('red'), '');
});

// ---------- 릴리스 서명·파일 목록 (site/src/release.js, tools/) ----------
import { generateKeyPairSync, sign as edSign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { writeFileSync as wf, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifySignature, sha256Hex, compareVersions, checkManifest } from '../site/src/release.js';

test('릴리스 서명: 맞는 열쇠·내용이면 통과, 한 바이트라도 바뀌거나 다른 열쇠면 실패', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = Buffer.from(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)).toString('base64');
  const data = Buffer.from(JSON.stringify({ version: '2.0.0' }));
  const sig = edSign(null, data, privateKey).toString('base64');
  assert.equal(await verifySignature(data, sig, pub), true);
  const tampered = Buffer.from(data); tampered[3] ^= 1;
  assert.equal(await verifySignature(tampered, sig, pub), false);
  const other = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  assert.equal(await verifySignature(data, sig, Buffer.from(other).toString('base64')), false);
  assert.equal(await verifySignature(data, sig, ''), false); // 공개 열쇠가 없으면 항상 실패
  assert.equal(await verifySignature(data, 'not-base64!!', pub), false);
});

test('버전 비교', () => {
  assert.ok(compareVersions('2.1.0', '2.0.9') > 0);
  assert.ok(compareVersions('2.0.0', '2.0.0') === 0);
  assert.ok(compareVersions('1.9.9', '2.0.0') < 0);
  assert.ok(compareVersions('10.0.0', '9.0.0') > 0);
});

test('업데이트 파일 목록: 만들기 → 형식 확인 → 지문 일치', async () => {
  const out = tempDir(join(tmpdir(), 'manifest-'));
  const worker = join(out, 'bundle.js'); wf(worker, 'export default { fetch() { return new Response("ok"); } };');
  execFileSync(process.execPath, [fileURLToPath(new URL('../tools/build-manifest.mjs', import.meta.url)), '--version', '2.0.0',
    '--commit', 'a'.repeat(40), '--repo', 'o/r', '--worker', worker, '--out', out], { stdio: 'ignore' });
  const m = JSON.parse(rf(join(out, 'update.json'), 'utf8'));
  assert.equal(checkManifest(m), '');
  assert.ok(m.assets.some((a) => a.path === '/assets/style.css'));
  assert.ok(!m.assets.some((a) => /\/(_headers|\.assetsignore)$/.test(a.path)), '설정 파일은 목록에서 빠져야 함');
  assert.ok(m.headers.includes('Cache-Control'), '_headers 내용은 따로 담김');
  const style = rf(new URL('../site/public/assets/style.css', import.meta.url));
  assert.equal(m.assets.find((a) => a.path === '/assets/style.css').sha256, await sha256Hex(style));
  // Cloudflare 구분값: wrangler 와 같은 방식 (BLAKE3(base64 내용 + 확장자) 앞 32자리)
  const { blake3 } = createRequire(new URL('../site/package.json', import.meta.url))('hash-wasm');
  assert.equal(m.assets.find((a) => a.path === '/assets/style.css').cf, (await blake3(Buffer.from(style).toString('base64') + 'css')).slice(0, 32));
  assert.ok(m.assets.every((a) => /^[0-9a-f]{32}$/.test(a.cf)));
  assert.notEqual(checkManifest({ ...m, assets: [{ ...m.assets[0], cf: 'xyz' }] }), '');
  assert.equal(m.worker.sha256, await sha256Hex(rf(join(out, 'worker.js'))));
  // 형식 검사: 경로 장난·지문 형식 오류는 거부
  assert.notEqual(checkManifest({ ...m, assets: [{ path: '/../secret', size: 1, sha256: 'a'.repeat(64) }] }), '');
  assert.notEqual(checkManifest({ ...m, version: '2.0' }), '');
  assert.notEqual(checkManifest({ ...m, worker: { ...m.worker, sha256: 'xyz' } }), '');
});

test('업데이트 설정: workers.dev 주소에서 Worker 이름 알아내기, 빠진 설정 알려 주기', async () => {
  const { updateSetup } = await import('../site/src/updater.js');
  const u = (host) => new URL(`https://${host}/settings/update`);
  const full = { CF_API_TOKEN: 't', CF_ACCOUNT_ID: '0123456789abcdef0123456789abcdef', RELEASE_PUBLIC_KEY: 'k' };
  assert.equal(updateSetup(full, u('my-blog.someone.workers.dev')).script, 'my-blog');
  assert.deepEqual(updateSetup(full, u('my-blog.someone.workers.dev')).missing, []);
  assert.deepEqual(updateSetup(full, u('myblog.com')).missing, ['script']); // 내 도메인이면 이름을 따로 적어야 함
  assert.equal(updateSetup({ ...full, CF_WORKER_NAME: 'site' }, u('myblog.com')).script, 'site');
  assert.deepEqual(updateSetup({ RELEASE_PUBLIC_KEY: 'k', CF_ACCOUNT_ID: 'abc' }, u('a.b.workers.dev')).missing, ['token', 'accountId']);
  assert.ok(updateSetup({}, u('a.b.workers.dev')).cfApi.startsWith('https://api.cloudflare.com/'));
  // 복사할 때 딸려 온 공백·보이지 않는 글자는 걸러냄
  const zw = updateSetup({ ...full, CF_ACCOUNT_ID: '\u200b 0123456789abcdef0123456789abcdef\ufeff\n' }, u('a.b.workers.dev'));
  assert.equal(zw.accountId, '0123456789abcdef0123456789abcdef');
  assert.deepEqual(zw.missing, []);
  // 틀렸을 때는 이유를 알려 줌
  assert.match(updateSetup({ ...full, CF_ACCOUNT_ID: '' }, u('a.b.workers.dev')).why.accountId, /비어/);
  assert.match(updateSetup({ ...full, CF_ACCOUNT_ID: 'Account ID: 0123' }, u('a.b.workers.dev')).why.accountId, /지금 14자, 영문 a~f·숫자가 아닌 글자 포함/);
  assert.match(updateSetup(full, u('myblog.com')).why.script, /CF_WORKER_NAME/);
  assert.match(updateSetup({ ...full, CF_ACCOUNT_ID: 'aacda798-2816-456a-abf5-e15490912782' }, u('a.b.workers.dev')).why.accountId, /데이터베이스 ID/);
  // 서명 확인 열쇠·주소를 바꾸는 시험용 값은 내 PC(localhost)에서만 받아들임
  const over = { ...full, RELEASE_PUBLIC_KEY: 'evil', UPDATE_CF_API: 'https://evil.example', UPDATE_GITHUB_BASE: 'https://evil.example' };
  const prod = updateSetup(over, u('a.b.workers.dev'));
  assert.notEqual(prod.publicKey, 'evil');
  assert.ok(prod.cfApi.startsWith('https://api.cloudflare.com/') && prod.github === 'https://github.com');
  assert.equal(updateSetup(over, new URL('http://localhost:8788/')).cfApi, 'https://evil.example');
});

// D1 흉내: 진짜 SQLite(node:sqlite)로 SQL 을 그대로 실행 (JSON 함수·RETURNING·ON CONFLICT 까지 실제와 같게 확인)
async function sqliteD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE settings (k TEXT PRIMARY KEY, v TEXT)');
  // 문장 하나 실행 (동기). D1 처럼 결과는 { results, meta }
  const exec = (sql, args) => {
    if (/^\s*select/i.test(sql) || /\breturning\b/i.test(sql)) { const rows = db.prepare(sql).all(...args); return { results: rows, meta: { changes: rows.length } }; }
    const r = db.prepare(sql).run(...args);
    return { results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  const mk = (sql, args = []) => ({
    sql, args,
    bind: (...a) => mk(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => exec(sql, args),
    run: async () => exec(sql, args),
  });
  return {
    raw: db,
    prepare: (sql) => mk(sql),
    // D1 의 batch 처럼 한 묶음을 끊김 없이 차례로 (중간에 다른 요청이 끼어들지 않음)
    batch: async (ss) => {
      db.exec('BEGIN');
      try {
        const out = ss.map((x) => exec(x.sql, x.args));
        db.exec('COMMIT');
        return out;
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

test('서버 오류 기록: 최근 20건(새것부터) · 확인 안 한 수 · 웹후크는 10분에 한 번 (실제 SQL)', async () => {
  const { recordError } = await import('../site/src/errors.js');
  const DB = await sqliteD1();
  const env = { DB, ALERT_WEBHOOK: 'https://hook.example/x' };
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, init) => { sent.push(JSON.parse(init.body)); return new Response('ok'); };
  try {
    // 동시에 여러 개가 나도 하나도 빠지지 않게 (읽고-고치고-쓰기가 아니라 DB 안에서 한 문장으로 고침)
    await Promise.all(Array.from({ length: 25 }, (_, i) => recordError(env, new URL('https://a.example/post?id=' + i + '&q=비밀'), new Error('오류 ' + i))));
  } finally { globalThis.fetch = realFetch; }
  const get = (k) => (DB.raw.prepare('SELECT v FROM settings WHERE k = ?').get(k) || {}).v;
  const log = JSON.parse(get('error_log'));
  assert.equal(log.length, 20);
  assert.equal(log[0].msg, '오류 24'); // 맨 앞이 가장 최근
  assert.equal(log[19].msg, '오류 5');
  assert.equal(log[0].path, '/post'); // 주소는 경로만 (검색어 등은 남기지 않음)
  assert.equal(get('error_unseen'), '25');
  assert.equal(sent.length, 1); // 10분에 한 번
  assert.match(sent[0].content, /서버 오류 1건/);
  // 멘션이 울리지 않게: 디스코드는 allowed_mentions 비움, 슬랙은 < > & 를 바꿈
  assert.deepEqual(sent[0].allowed_mentions, { parse: [] });
  // 슬랙의 특수 멘션(<!channel>) 표기는 글자로 바뀜
  DB.raw.prepare("UPDATE settings SET v = '0' WHERE k = 'error_alert_at'").run();
  const sent2 = [];
  globalThis.fetch = async (u, init) => { sent2.push(JSON.parse(init.body)); return new Response('ok'); };
  try { await recordError(env, new URL('https://a.example/@everyone'), new Error('<!channel> & 오류')); } finally { globalThis.fetch = realFetch; }
  assert.ok(sent2[0].text.includes('&lt;!channel&gt; &amp; 오류') && !sent2[0].text.includes('<!channel>'));
  assert.deepEqual(sent2[0].allowed_mentions, { parse: [] });
  // 예전 형식(깨진 값)이 남아 있어도 새로 시작
  DB.raw.prepare("UPDATE settings SET v = '깨진 값' WHERE k = 'error_log'").run();
  await recordError({ DB }, new URL('https://a.example/x'), new Error('새 오류'));
  assert.deepEqual(JSON.parse(get('error_log')).map((x) => x.msg), ['새 오류']);
});

test('릴리스 설명(마크다운) → 업데이트 화면 HTML: 정해 둔 모양만, 나머지는 글자 그대로', async () => {
  const { notesToHtml } = await import('../site/src/release.js');
  const md = '## 제목\n\n첫 줄\n둘째 줄\n\n    - 항목 `코드` **굵게**<br>\n        - 안쪽 항목\n    - 둘째 항목\n---\n[링크](https://github.com/x) [나쁜](javascript:alert(1)) <script>alert(1)</script> <img src=x onerror=alert(1)>';
  const html = notesToHtml(md);
  assert.equal(html,
    '<h3>제목</h3><p>첫 줄<br>둘째 줄</p>' +
    '<ul><li>항목 <code>코드</code> <strong>굵게</strong><ul><li>안쪽 항목</li></ul></li><li>둘째 항목</li></ul><hr>' +
    '<p><a href="https://github.com/x" target="_blank" rel="noopener">링크</a> [나쁜](javascript:alert(1)) &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(1)&gt;</p>');
  // 링크 주소에 따옴표를 넣어 속성을 깨려 해도 이스케이프됨
  assert.ok(!notesToHtml('[x](https://a.example/"onmouseover="alert(1))').includes('"onmouseover'));
  // 서명 대상이 아닌 설명 파일: 공백·탭이 아주 많은 줄도 빨리 끝나고(예전엔 수 초), 앞 32KB 까지만
  const t0 = Date.now();
  notesToHtml('\t'.repeat(50000) + 'x\n' + ' '.repeat(200000) + 'y');
  assert.ok(Date.now() - t0 < 500, `느림 ${Date.now() - t0}ms`);
  assert.ok(!notesToHtml('a'.repeat(40 * 1024) + '\n\n끝부분').includes('끝부분'));
  // 두 단계 사이 들여쓰기로 바깥으로 나온 항목: <ul> 안에 바로 <ul> 이 생기지 않음
  assert.equal(notesToHtml('- a\n    - b\n  - c\n- d'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li><li>d</li></ul>');
  // 굵게 안에 코드가 있어도 굵게로 (코드 안의 ** 는 그대로, 링크 주소에는 코드가 끼지 않음)
  assert.equal(notesToHtml('**관리자 페이지의 `업데이트` 버튼**'), '<p><strong>관리자 페이지의 <code>업데이트</code> 버튼</strong></p>');
  assert.equal(notesToHtml('`a**b**c` **굵게**'), '<p><code>a**b**c</code> <strong>굵게</strong></p>');
  assert.ok(!notesToHtml('[x](https://a.example/`y`)').includes('<a '));
  assert.ok(!notesToHtml('[x](https://a.example/**b**)').includes('href="https://a.example/<'));
  assert.equal(notesToHtml(''), '');
});

test('AVIF: 위치 정보 등(Exif·XMP)이 들어 있으면 null(업로드 거절), 없으면 그대로', () => {
  const avif = (extra) => new Uint8Array([0, 0, 0, 0x1c, ...Buffer.from('ftypavif'), 0, 0, 0, 0, ...Buffer.from('mif1avifmeta'), ...Buffer.from(extra), 1, 2, 3]);
  const plain = avif('iinfinfeav01');
  assert.equal(stripMetadata(plain, 'avif'), plain);
  assert.equal(stripMetadata(avif('iinfinfeav01infeExif'), 'avif'), null);
  assert.equal(stripMetadata(avif('infemimehttp://ns.adobe.com/xap/1.0/'), 'avif'), null);
  // XMP 내용이 뒤쪽(256KB 밖)에 있어도 앞부분 항목 목록의 종류 이름으로 잡음
  const far = new Uint8Array(400 * 1024); const head = avif('infemimeapplication/rdf+xml'); far.set(head);
  far.set(Buffer.from('http://ns.adobe.com/xap/1.0/'), 300 * 1024);
  assert.equal(stripMetadata(far, 'avif'), null);
});

test('AVIF: 실제 파일 — 상자 구조를 따라 사진 데이터(mdat)는 건너뛰고, meta 가 사진 데이터 뒤에 있어도 찾음', () => {
  const plain = fixture('plain.avif');
  assert.equal(stripMetadata(plain, 'avif'), plain);
  assert.equal(stripMetadata(fixture('exif.avif'), 'avif'), null);
  assert.equal(stripMetadata(fixture('xmp.avif'), 'avif'), null);
  // ftyp · mdat · meta 순서(항목 목록이 사진 데이터 뒤)로 바꿔도 거절
  const box = (b) => { const out = []; for (let i = 0; i < b.length;) { const n = Buffer.from(b).readUInt32BE(i); out.push(Buffer.from(b.subarray(i, i + n))); i += n; } return out; };
  const [ftyp, meta, mdat] = box(fixture('exif.avif'));
  assert.equal(stripMetadata(new Uint8Array(Buffer.concat([ftyp, mdat, meta])), 'avif'), null);
  // 사진 데이터 속 우연한 글자(application/rdf+xml)는 상자 구조가 맞으면 보지 않음
  const [pf, pm, pd] = box(plain);
  const noisy = Buffer.concat([pd.subarray(0, 8), Buffer.from('application/rdf+xml'), pd.subarray(8)]); noisy.writeUInt32BE(noisy.length, 0);
  const n2 = new Uint8Array(Buffer.concat([pf, pm, noisy]));
  assert.equal(stripMetadata(n2, 'avif'), n2);
});

test('일부러 잘게 쪼갠 파일은 처리 시간·메모리를 쓰지 않고 거절 (보통 사진은 그대로)', () => {
  const N = 4e6;
  const tiny = new Uint8Array(N); tiny.set([0xff, 0xd8]); for (let i = 2; i + 4 <= N; i += 4) tiny.set([0xff, 0xe0, 0, 2], i);
  let t = performance.now();
  assert.equal(stripMetadata(tiny, 'jpg'), null);
  const sos = new Uint8Array(N); sos.set([0xff, 0xd8, 0xff, 0xda, 0, 2]); for (let i = 6; i + 2 <= N; i += 2) sos.set([0xff, 0x00], i);
  assert.equal(stripMetadata(sos, 'jpg'), null);
  const png = new Uint8Array(N); png.set([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]); for (let i = 8; i + 12 <= N; i += 12) png.set([0, 0, 0, 0, 0x49, 0x44, 0x41, 0x54], i);
  assert.equal(stripMetadata(png, 'png'), null);
  assert.ok(performance.now() - t < 500, String(performance.now() - t));
  // 보통 사진·점진적 JPEG 은 그대로
  for (const f of ['clean.jpg', 'progressive.jpg', 'clean.png', 'clean.webp']) { const b = fixture(f); assert.equal(stripMetadata(b, f.split('.')[1]), b, f); }
});

test('JPEG 재시작 표식이 블록마다 촘촘한 큰 사진도 그대로 (재시작 표식만 가득한 파일은 거절)', () => {
  const N = 4e6;
  const ok = new Uint8Array(N); ok.set([0xff, 0xd8, 0xff, 0xda, 0, 2]);
  let i = 6; for (let k = 0; i + 3 <= N - 2; i += 3, k++) ok.set([0x11, 0xff, 0xd0 + (k % 8)], i); // 데이터 1바이트마다 재시작 표식
  ok.set([0xff, 0xd9], N - 2);
  assert.equal(stripMetadata(ok, 'jpg'), ok);
  const flood = new Uint8Array(N); flood.set([0xff, 0xd8, 0xff, 0xda, 0, 2]);
  for (let j = 6; j + 2 <= N; j += 2) flood.set([0xff, 0xd0 + ((j / 2) % 8)], j);
  assert.equal(stripMetadata(flood, 'jpg'), null);
});

test('WebP: 전체 크기 뒤에 덧붙은 내용·C2PA 청크를 지움 / PNG: C2PA(caBX) 지움 / GIF: 색 프로필은 남김', () => {
  const webp = fixture('clean.webp');
  const out = stripMetadata(new Uint8Array(Buffer.concat([Buffer.from(webp), Buffer.from('EXIF덧붙은 내용')])), 'webp');
  assert.equal(sha(out), sha(webp));
  const riff = Buffer.from(webp).readUInt32LE(4);
  const c2pa = Buffer.concat([Buffer.from('C2PA'), Buffer.from([4, 0, 0, 0]), Buffer.from('gps!')]);
  const withC2pa = Buffer.concat([Buffer.from(webp), c2pa]); withC2pa.writeUInt32LE(riff + c2pa.length, 4);
  assert.equal(sha(stripMetadata(new Uint8Array(withC2pa), 'webp')), sha(webp));
  const png = Buffer.from(fixture('clean.png'));
  const chunk = pngChunk;
  const withCabx = Buffer.concat([png.subarray(0, 33), chunk('caBX', Buffer.from('jumbf')), png.subarray(33)]);
  assert.equal(sha(stripMetadata(new Uint8Array(withCabx), 'png')), sha(png));
  const gifHead = Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAACAkQBADs=', 'base64');
  const icc = Buffer.concat([Buffer.from([0x21, 0xff, 11]), Buffer.from('ICCRGBG1012'), Buffer.from([3, 1, 2, 3, 0])]);
  const gif = new Uint8Array(Buffer.concat([gifHead.subarray(0, 13), icc, gifHead.subarray(13)]));
  assert.equal(stripMetadata(gif, 'gif'), gif);
});

test('IP 묶음: IPv6 는 기본 /64, 댓글은 /48 로', async () => {
  const { ipGroup } = await import('../site/src/security.js');
  assert.equal(ipGroup('2001:db8:1:2:3:4:5:6'), '2001:db8:1:2::/64');
  assert.equal(ipGroup('2001:db8:1:2:3:4:5:6', 48), '2001:db8:1::/48');
  assert.equal(ipGroup('2001:db8:1:ffff::9', 48), ipGroup('2001:db8:1:2::1', 48));
  assert.equal(ipGroup('203.0.113.5', 48), '203.0.113.5');
});

test('사진: WebP 끝 채움 바이트를 뺀 크기·옛 META 청크, JPEG "Exif\\0\\xFF" EXIF 도 처리', () => {
  const webp = Buffer.from(fixture('clean.webp'));
  // 마지막 청크 길이가 홀수(3)라 채움 1바이트가 붙는데, 전체 크기에는 그 바이트를 빼고 적은 파일: 고치지 않고 그대로 둠
  const chunk = Buffer.concat([Buffer.from('ZZZZ'), Buffer.from([3, 0, 0, 0]), Buffer.from('abc'), Buffer.from([0])]);
  const f = Buffer.concat([webp, chunk]); f.writeUInt32LE(webp.length - 8 + 8 + 3, 4); // 채움 바이트는 크기에 넣지 않음
  assert.equal(stripMetadata(new Uint8Array(f), 'webp').length, f.length);
  const meta = Buffer.concat([Buffer.from('META'), Buffer.from([4, 0, 0, 0]), Buffer.from('gps!')]);
  const withMeta = Buffer.concat([webp, meta]); withMeta.writeUInt32LE(withMeta.length - 8, 4);
  assert.equal(sha(stripMetadata(new Uint8Array(withMeta), 'webp')), sha(webp));
  const gps = Buffer.from(fixture('gps.jpg'));
  const i = gps.indexOf(Buffer.from('Exif\0\0', 'latin1')); const ff = Buffer.from(gps); ff[i + 5] = 0xff;
  const out = Buffer.from(stripMetadata(new Uint8Array(ff), 'jpg'));
  assert.ok(out.length && sha(out) !== sha(ff)); // GPS 를 지운 사본
});

test('JPEG: EXIF 미리보기 사진(IFD1)도 지움 (잘라 내기 전 원본 모습이 남지 않게)', () => {
  // TIFF(작은 끝): IFD0(항목 0개) → IFD1(미리보기 위치·길이) → 미리보기 데이터 'THUMB-ORIGINAL'
  const thumb = Buffer.from('THUMB-ORIGINAL', 'latin1');
  const t = Buffer.alloc(8 + 6 + 2 + 24 + 4 + thumb.length);
  t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(0, 8); t.writeUInt32LE(14, 10);                  // IFD0: 항목 0, 다음 IFD = 14
  t.writeUInt16LE(2, 14);                                           // IFD1: 항목 2
  t.writeUInt16LE(0x0201, 16); t.writeUInt16LE(4, 18); t.writeUInt32LE(1, 20); t.writeUInt32LE(44, 24);
  t.writeUInt16LE(0x0202, 28); t.writeUInt16LE(4, 30); t.writeUInt32LE(1, 32); t.writeUInt32LE(thumb.length, 36);
  t.writeUInt32LE(0, 40); thumb.copy(t, 44);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), t]); app1.writeUInt16BE(app1.length - 2, 2);
  const jpg = Buffer.from(fixture('clean.jpg'));
  const withThumb = Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
  const out = Buffer.from(stripMetadata(new Uint8Array(withThumb), 'jpg'));
  assert.ok(withThumb.includes(thumb) && !out.includes(thumb) && out.length === withThumb.length);
});

// EXIF(TIFF)를 JPEG 에 넣기
const jpegWithExif = (t) => {
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, 0]), Buffer.from('Exif\0\0', 'latin1'), t]); app1.writeUInt16BE(app1.length - 2, 2);
  const jpg = Buffer.from(fixture('clean.jpg'));
  return Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]);
};
const ent = (t, at, tag, type, count, val) => { t.writeUInt16LE(tag, at); t.writeUInt16LE(type, at + 2); t.writeUInt32LE(count, at + 4); t.writeUInt32LE(val, at + 8); };

test('JPEG: 압축하지 않은 미리보기(조각 여러 개)·카메라 회사별 정보(MakerNote)도 지우고, 사진 방향은 그대로', () => {
  const mn = Buffer.from('MAKER-PREVIEW-SECRET', 'latin1'), sa = Buffer.from('STRIPA-', 'latin1'), sb = Buffer.from('STRIPB-', 'latin1');
  const t = Buffer.alloc(136);
  t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(2, 8); ent(t, 10, 0x0112, 3, 1, 6); ent(t, 22, 0x8769, 4, 1, 38); t.writeUInt32LE(56, 34); // IFD0: 방향=6, Exif → 38, 다음 IFD1 → 56
  t.writeUInt16LE(1, 38); ent(t, 40, 0x927c, 7, mn.length, 102);                                          // Exif: MakerNote
  t.writeUInt16LE(2, 56); ent(t, 58, 0x0111, 4, 2, 86); ent(t, 70, 0x0117, 4, 2, 94);                      // IFD1: 조각 위치들·길이들
  t.writeUInt32LE(122, 86); t.writeUInt32LE(129, 90); t.writeUInt32LE(sa.length, 94); t.writeUInt32LE(sb.length, 98);
  mn.copy(t, 102); sa.copy(t, 122); sb.copy(t, 129);
  const src = jpegWithExif(t);
  const out = Buffer.from(stripMetadata(new Uint8Array(src), 'jpg'));
  assert.ok(src.includes(mn) && src.includes(sa));
  assert.ok(!out.includes(mn) && !out.includes(sa) && !out.includes(sb) && out.length === src.length);
  const b = out.indexOf(Buffer.from('Exif\0\0', 'latin1')) + 6;
  assert.equal(out.readUInt16LE(b + 10), 0x0112); assert.equal(out.readUInt16LE(b + 18), 6); // 방향 그대로
});

test('JPEG: 깨진 EXIF(미리보기 칸이 IFD0 과 겹치거나 블록 밖, MakerNote 가 블록 밖, 포인터가 둘)는 통째로 버림 — 남은 것이 없다고 할 수 없으므로', () => {
  const gone = (t) => assert.equal(Buffer.from(stripMetadata(new Uint8Array(jpegWithExif(t)), 'jpg')).indexOf(Buffer.from('Exif\0\0', 'latin1')), -1);
  const base = (n) => { const t = Buffer.alloc(n); t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4); return t; };
  let t = base(30); t.writeUInt16LE(1, 8); ent(t, 10, 0x0112, 3, 1, 6); t.writeUInt32LE(8, 22); gone(t);      // 다음 IFD 가 IFD0 자신
  t = base(30); t.writeUInt16LE(1, 8); ent(t, 10, 0x0112, 3, 1, 6); t.writeUInt32LE(9999, 22); gone(t);         // 다음 IFD 가 블록 밖
  t = base(60); t.writeUInt16LE(1, 8); ent(t, 10, 0x8769, 4, 1, 26); t.writeUInt16LE(1, 26); ent(t, 28, 0x927c, 7, 500, 44); gone(t); // MakerNote 끝이 블록 밖
  t = base(80); t.writeUInt16LE(2, 8); ent(t, 10, 0x8769, 4, 1, 38); ent(t, 22, 0x8769, 4, 1, 38); t.writeUInt16LE(1, 38); ent(t, 40, 0x9003, 2, 1, 0); gone(t); // Exif 포인터 둘
});

test('JPEG: 깨진 EXIF 의 값 위치가 머리말·IFD0 을 가리켜도 지우지 않음 (미리보기 값·MakerNote)', () => {
  const t = Buffer.alloc(80);
  t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
  t.writeUInt16LE(2, 8); ent(t, 10, 0x0112, 3, 1, 6); ent(t, 22, 0x8769, 4, 1, 38); t.writeUInt32LE(56, 34);
  t.writeUInt16LE(1, 38); ent(t, 40, 0x927c, 7, 16, 0);                // MakerNote 위치 = 0 (머리말)
  t.writeUInt16LE(1, 56); ent(t, 58, 0x011a, 5, 1, 8);                 // IFD1 의 값 위치 = 8 (IFD0)
  const out = Buffer.from(stripMetadata(new Uint8Array(jpegWithExif(t)), 'jpg'));
  const b = out.indexOf(Buffer.from('Exif\0\0', 'latin1')) + 6;
  assert.equal(out.toString('latin1', b, b + 2), 'II'); assert.equal(out.readUInt16LE(b + 2), 42);
  assert.equal(out.readUInt16LE(b + 8), 2); assert.equal(out.readUInt16LE(b + 10), 0x0112); assert.equal(out.readUInt16LE(b + 18), 6);
});

test('JPEG: 미리보기 길이가 2바이트(SHORT)로 적힌 빅 엔디언 EXIF 도 미리보기를 지움', () => {
  const thumb = Buffer.from('BE-THUMB-ORIGINAL', 'latin1');
  const t = Buffer.alloc(8 + 6 + 2 + 24 + 4 + thumb.length);
  t.write('MM', 0, 'latin1'); t.writeUInt16BE(42, 2); t.writeUInt32BE(8, 4);
  t.writeUInt16BE(0, 8); t.writeUInt32BE(14, 10);
  t.writeUInt16BE(2, 14);
  t.writeUInt16BE(0x0201, 16); t.writeUInt16BE(4, 18); t.writeUInt32BE(1, 20); t.writeUInt32BE(44, 24);
  t.writeUInt16BE(0x0202, 28); t.writeUInt16BE(3, 30); t.writeUInt32BE(1, 32); t.writeUInt16BE(thumb.length, 36); // SHORT: 값이 앞 2바이트에
  thumb.copy(t, 44);
  const out = Buffer.from(stripMetadata(new Uint8Array(jpegWithExif(t)), 'jpg'));
  assert.ok(!out.includes(thumb));
});

test('JPEG: 지울 수 없는 자리(IFD0)를 가리키는 미리보기·위치 정보면 EXIF 를 통째로 버림 (남기지 않음)', () => {
  for (const tag of [0x0201, 0x8825]) {
    const t = Buffer.alloc(80);
    t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4);
    t.writeUInt16LE(2, 8); ent(t, 10, 0x0112, 3, 1, 6);
    if (tag === 0x8825) { ent(t, 22, 0x8825, 4, 1, 38); t.writeUInt32LE(0, 34); t.writeUInt16LE(1, 38); ent(t, 40, 0x0002, 5, 3, 8); } // GPS 값 자리 = IFD0
    else { ent(t, 22, 0x0000, 3, 1, 0); t.writeUInt32LE(38, 34); t.writeUInt16LE(2, 38); ent(t, 40, 0x0201, 4, 1, 8); t.writeUInt32LE(0, 52); } // 미리보기 자리 = IFD0, 길이 없음
    const out = Buffer.from(stripMetadata(new Uint8Array(jpegWithExif(t)), 'jpg'));
    assert.equal(out.indexOf(Buffer.from('Exif\0\0', 'latin1')), -1, tag.toString(16));
  }
});

test('PNG: 끝이 잘린 파일도 앞에서 걸러 낸 글·EXIF 청크는 남기지 않음', () => {
  const chunk = pngChunk;
  const gpsText = Buffer.from('exif:GPSLatitude\x0037/1 30/1', 'latin1');
  const whole = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13)), chunk('tEXt', gpsText), chunk('IDAT', Buffer.alloc(200, 7))]);
  const cut = whole.subarray(0, whole.length - 50); // IDAT 가 잘림
  const out = stripMetadata(new Uint8Array(cut), 'png');
  assert.ok(out && !Buffer.from(out).includes(Buffer.from('GPSLatitude')) && Buffer.from(out).includes(Buffer.from('IDAT')));
  // 잘린 마지막 청크가 글 청크면 그것도 버림
  const cut2 = Buffer.concat([whole.subarray(0, 8 + 25), chunk('tEXt', gpsText).subarray(0, 20)]);
  const out2 = stripMetadata(new Uint8Array(cut2), 'png');
  assert.ok(out2 && !Buffer.from(out2).includes(Buffer.from('GPSLat')));
});

test('PNG: 중간 청크의 길이만 망가진 파일(뒤에 글·EXIF 청크가 이어짐)은 거절 — 끝이 잘린 것으로 보고 통째로 남기지 않음', () => {
  const chunk = pngChunk;
  const idat = chunk('IDAT', Buffer.alloc(100, 7)); idat.writeUInt32BE(999999, 0); // 길이가 터무니없이 큼
  for (const tail of [chunk('tEXt', Buffer.from('GPSLatitude\x0037.5', 'latin1')), chunk('eXIf', Buffer.from('MM\0*', 'latin1'))]) {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', Buffer.alloc(13)), idat, tail, chunk('IEND', Buffer.alloc(0))]);
    assert.equal(stripMetadata(new Uint8Array(png), 'png'), null);
  }
});

test('PNG: 그림 데이터 청크의 길이가 조금 모자라거나 넘치게 망가진 파일도, 뒤에 EXIF·글·덧붙은 사진이 있으면 거절', () => {
  const chunk = pngChunk;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const build = (delta, tail, after = Buffer.alloc(0)) => {
    const idat = chunk('IDAT', Buffer.alloc(100, 7)); idat.writeUInt32BE(100 + delta, 0);
    return Buffer.concat([sig, chunk('IHDR', Buffer.alloc(13)), idat, tail, chunk('IEND', Buffer.alloc(0)), after]);
  };
  const exif = chunk('eXIf', Buffer.from('MM\0*GPS-SECRET-DATA-0123456789', 'latin1'));
  const xmp = chunk('iTXt', Buffer.from('XML:com.adobe.xmp\0\0\0\0\0<x:xmpmeta> exif:GPSLatitude="37,30N" </x:xmpmeta>', 'latin1'));
  for (const delta of [-7, -3, -1, 1, 4, 10]) {
    for (const tail of [exif, xmp]) assert.equal(stripMetadata(new Uint8Array(build(delta, tail)), 'png'), null, `delta ${delta}`);
  }
  // 길이가 망가진 데다 그림 끝 뒤에 EXIF 가 든 사진이 덧붙은 경우
  const appended = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 30]), Buffer.from('Exif\0\0MM\0* GPSLatitude', 'latin1')]);
  assert.equal(stripMetadata(new Uint8Array(build(-2, Buffer.alloc(0), appended)), 'png'), null);
  // 길이가 망가졌어도 뒤에 아무 메타데이터가 없으면 받음
  assert.ok(stripMetadata(new Uint8Array(build(-2, Buffer.alloc(0))), 'png'));
});

test('구조가 이상한 JPEG 은 전체에서 메타데이터 표시를 찾음 (256KB 너머의 XMP 도)', () => {
  const jpg = Buffer.alloc(400 * 1024); jpg[0] = 0xff; jpg[1] = 0xd8; // 시작 표시 뒤가 표식이 아님
  Buffer.from('http://ns.adobe.com/xap/1.0/', 'latin1').copy(jpg, 300 * 1024);
  assert.equal(stripMetadata(new Uint8Array(jpg), 'jpg'), null);
});

test('PNG: 버리는 청크(EXIF·글)의 길이가 조금 모자라거나 넘치게 망가져도 위치 정보가 남지 않음 (앞쪽·뒤쪽 어디에 있든)', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const secret = Buffer.from('GPS-SECRET', 'latin1');
  const exifData = Buffer.concat([Buffer.from('MM\0*\0\0\0\x08', 'latin1'), Buffer.alloc(30, 0x41), secret, Buffer.alloc(30, 0x42)]);
  const idat = pngChunk('IDAT', Buffer.alloc(300, 7)), ihdr = pngChunk('IHDR', Buffer.alloc(13)), iend = pngChunk('IEND', Buffer.alloc(0));
  let n = 0;
  for (const type of ['eXIf', 'tEXt', 'iTXt']) {
    for (let delta = -70; delta <= 70; delta++) {
      if (!delta) continue;
      const meta = pngChunk(type, exifData); meta.writeUInt32BE(exifData.length + delta, 0);
      for (const [label, png] of [['앞', [sig, ihdr, meta, idat, iend]], ['뒤', [sig, ihdr, idat, meta, iend]], ['뒤+그림', [sig, ihdr, idat, meta, idat, iend]]]) {
        const out = stripMetadata(new Uint8Array(Buffer.concat(png)), 'png');
        assert.ok(out === null || !Buffer.from(out).includes(secret), `${type} ${label} delta ${delta}`);
        n++;
      }
    }
  }
  assert.ok(n > 800);
  // 길이가 멀쩡하면 지운 결과를 받음
  const ok = stripMetadata(new Uint8Array(Buffer.concat([sig, ihdr, pngChunk('eXIf', exifData), idat, iend])), 'png');
  assert.equal(sha(ok), sha(Buffer.concat([sig, ihdr, idat, iend])));
});

test('PNG: 그림 청크의 길이가 망가져 뒤의 EXIF·끝 표시까지 삼켜도(끝 표시 없이 끝남) 위치 정보가 남지 않음', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const exif = pngChunk('eXIf', Buffer.from('MM\0*GPS-SECRET-DATA-0123456789', 'latin1'));
  const iend = pngChunk('IEND', Buffer.alloc(0));
  const idat = pngChunk('IDAT', Buffer.alloc(100, 7)); idat.writeUInt32BE(100 + exif.length + iend.length, 0); // 파일 끝에 꼭 맞게
  const out = stripMetadata(new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', Buffer.alloc(13)), idat, exif, iend])), 'png');
  assert.ok(out === null || !Buffer.from(out).includes(Buffer.from('GPS-SECRET')));
});

test('PNG: 확인값만 틀린 글·EXIF 청크는 (바로 뒤가 온전한 청크면) 지우고 받음, 경계가 어긋났으면 거절 / 작은 남길 청크의 확인값이 틀리면 뒤에 메타데이터가 없을 때만 받음', () => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = pngChunk('IHDR', Buffer.alloc(13)), idat = pngChunk('IDAT', Buffer.alloc(50, 7)), iend = pngChunk('IEND', Buffer.alloc(0));
  const text = pngChunk('tEXt', Buffer.from('Comment\0hello', 'latin1')); text[text.length - 1] ^= 1;
  assert.equal(sha(stripMetadata(new Uint8Array(Buffer.concat([sig, ihdr, text, idat, iend])), 'png')), sha(Buffer.concat([sig, ihdr, idat, iend])));
  const shortText = Buffer.from(text); shortText.writeUInt32BE(10, 0); // 길이가 모자라게 망가짐 → 뒤가 청크 머리가 아님
  assert.equal(stripMetadata(new Uint8Array(Buffer.concat([sig, ihdr, shortText, idat, iend])), 'png'), null);
  const phys = pngChunk('pHYs', Buffer.alloc(9, 1)); phys[phys.length - 1] ^= 1;
  const plain = new Uint8Array(Buffer.concat([sig, ihdr, phys, idat, iend]));
  assert.ok(stripMetadata(plain, 'png')); // 흔적이 없으면 받음
  const withExif = Buffer.concat([sig, ihdr, phys, idat, pngChunk('eXIf', Buffer.from('MM\0*GPS', 'latin1')), iend]);
  assert.equal(stripMetadata(new Uint8Array(withExif), 'png'), null);
});

test('JPEG: EXIF·XMP 가 아닌 APP1(이름이 다른 정보 블록)도 지움', () => {
  const jpg = Buffer.from(fixture('clean.jpg'));
  const body = Buffer.from('Exf1\0\0MM\0*GPS-SECRET', 'latin1');
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, 0, body.length + 2]), body]);
  const out = stripMetadata(new Uint8Array(Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)])), 'jpg');
  assert.equal(sha(out), sha(jpg));
});

test('JPEG: EXIF 안에 따로 넣은 XMP·IPTC 값도 지우고, 미리보기 뒤에 이어진 칸(IFD2)이 있으면 EXIF 를 버림 / 대소문자만 다른 EXIF 이름은 EXIF 로 처리', () => {
  const jpg = Buffer.from(fixture('clean.jpg'));
  // TIFF(큰 끝): IFD0 = 방향(0x0112) + 지정한 태그 하나 → 값은 IFD0 뒤에
  const tiff = (tag, val, ifd1 = null) => {
    const ifd0 = 8, n = 2, valAt = ifd0 + 2 + n * 12 + 4;
    const ifd1At = valAt + val.length;
    const t = Buffer.alloc(ifd1At + (ifd1 ? ifd1.length : 0));
    t.write('MM\0*', 0, 'latin1'); t.writeUInt32BE(ifd0, 4); t.writeUInt16BE(n, ifd0);
    t.writeUInt16BE(0x0112, ifd0 + 2); t.writeUInt16BE(3, ifd0 + 4); t.writeUInt32BE(1, ifd0 + 6); t.writeUInt16BE(6, ifd0 + 10); // 방향: 90도
    t.writeUInt16BE(tag, ifd0 + 14); t.writeUInt16BE(7, ifd0 + 16); t.writeUInt32BE(val.length, ifd0 + 18); t.writeUInt32BE(valAt, ifd0 + 22);
    t.writeUInt32BE(ifd1 ? ifd1At : 0, ifd0 + 2 + n * 12);
    val.copy(t, valAt); if (ifd1) ifd1.copy(t, ifd1At);
    return t;
  };
  const withApp1 = (name, t) => { const body = Buffer.concat([Buffer.from(name, 'latin1'), t]); return Buffer.concat([jpg.subarray(0, 2), Buffer.from([0xff, 0xe1, body.length + 2 >> 8, (body.length + 2) & 255]), body, jpg.subarray(2)]); };
  const xmp = Buffer.from('<x:xmpmeta><exif:GPSLatitude>37,30N</exif:GPSLatitude></x:xmpmeta>', 'latin1');
  for (const tag of [0x02bc, 0x83bb, 0x8649]) {
    const out = Buffer.from(stripMetadata(new Uint8Array(withApp1('Exif\0\0', tiff(tag, xmp))), 'jpg'));
    assert.ok(!out.includes(Buffer.from('GPSLatitude')) && out.includes(Buffer.from('Exif\0\0MM')), tag.toString(16)); // EXIF(방향)은 남김
  }
  // IFD1(빈 칸) 뒤에 IFD2 가 이어지면 EXIF 를 통째로 버림
  const ifd1 = Buffer.alloc(6); ifd1.writeUInt32BE(1, 2); // 항목 0개 + 다음 칸 위치(0 이 아님)
  const out2 = Buffer.from(stripMetadata(new Uint8Array(withApp1('Exif\0\0', tiff(0x010e, Buffer.from('a photo title here'), ifd1))), 'jpg'));
  assert.equal(sha(out2), sha(jpg));
  // 'EXIF\0\0' 으로 적은 EXIF: 위치 정보만 지우고 남김
  const out3 = Buffer.from(stripMetadata(new Uint8Array(withApp1('EXIF\0\0', tiff(0x02bc, xmp))), 'jpg'));
  assert.ok(!out3.includes(Buffer.from('GPSLatitude')) && out3.includes(Buffer.from('EXIF\0\0MM')));
});

test('GIF: 끝이 잘린 파일의 주석 확장은 남기지 않고, 잘린 그림은 남김', () => {
  const gif = Buffer.from('R0lGODlhAQABAAAAACwAAAAAAQABAAACAkQBADs=', 'base64');
  const head = gif.subarray(0, 13), img = gif.subarray(13, gif.length - 1);
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, 20]), Buffer.from('my home is at 37.5N!', 'latin1'), Buffer.from([0])]);
  // 주석 도중에 잘림 → 주석은 버리고 앞의 그림은 남김
  const cut1 = Buffer.concat([head, img, comment.subarray(0, 15)]);
  const out1 = stripMetadata(new Uint8Array(cut1), 'gif');
  assert.ok(out1 && !Buffer.from(out1).includes(Buffer.from('home')) && Buffer.from(out1).includes(img));
  // 주석 뒤 그림 도중에 잘림 → 주석은 버리고 잘린 그림은 남김
  const cut2 = Buffer.concat([head, comment, img.subarray(0, img.length - 2)]);
  const out2 = stripMetadata(new Uint8Array(cut2), 'gif');
  assert.ok(out2 && !Buffer.from(out2).includes(Buffer.from('home')) && Buffer.from(out2).includes(img.subarray(0, img.length - 2)));
  // 알 수 없는 바이트 뒤에 숨긴 주석도 버림
  const junk = Buffer.concat([head, img, Buffer.from([0x99]), comment, Buffer.from([0x3b])]);
  const out3 = stripMetadata(new Uint8Array(junk), 'gif');
  assert.ok(out3 && !Buffer.from(out3).includes(Buffer.from('home')));
});

test('JPEG: 끝 표시가 없는 사진 뒤에 글로 된 위치 정보가 붙어 있으면 거절', () => {
  const jpg = Buffer.from(fixture('clean.jpg'));
  const noEnd = jpg.subarray(0, jpg.length - 2); // 끝 표시(FFD9)를 뗌
  assert.ok(stripMetadata(new Uint8Array(noEnd), 'jpg')); // 덧붙은 것이 없으면 그대로 받음
  assert.equal(stripMetadata(new Uint8Array(Buffer.concat([noEnd, Buffer.from('<x:xmpmeta> exif:GPSLatitude="37,30N"')])), 'jpg'), null);
});

test('JPEG: 위치 정보 포인터가 촬영 정보 칸·미리보기 칸 안에 있으면 EXIF 를 통째로 버림', () => {
  const gone = (t) => assert.equal(Buffer.from(stripMetadata(new Uint8Array(jpegWithExif(t)), 'jpg')).indexOf(Buffer.from('Exif\0\0', 'latin1')), -1);
  const base = (n) => { const t = Buffer.alloc(n); t.write('II', 0, 'latin1'); t.writeUInt16LE(42, 2); t.writeUInt32LE(8, 4); return t; };
  let t = base(90); t.writeUInt16LE(1, 8); ent(t, 10, 0x8769, 4, 1, 26); t.writeUInt16LE(1, 26); ent(t, 28, 0x8825, 4, 1, 50); t.write('GPS-SECRET', 50, 'latin1'); gone(t); // 촬영 정보 칸 안
  t = base(90); t.writeUInt16LE(0, 8); t.writeUInt32LE(14, 10); t.writeUInt16LE(1, 14); ent(t, 16, 0x8825, 4, 1, 50); t.write('GPS-SECRET', 50, 'latin1'); gone(t);       // 미리보기 칸 안
  t = base(90); t.writeUInt16LE(0, 8); t.writeUInt32LE(14, 10); t.writeUInt16LE(1, 14); ent(t, 16, 0x8769, 4, 1, 50); t.writeUInt16LE(0, 50); gone(t);                      // 미리보기 칸 안의 촬영 정보 포인터
});

test('서명 도구: 구분값에 넣는 확장자는 wrangler 와 같은 방식, 모르는 선택지는 거부', async () => {
  const { assetExt, unknownFlags } = await import('../tools/sign-config.mjs');
  assert.equal(assetExt('/assets/a.min.js'), 'js'); assert.equal(assetExt('/a/b.woff2'), 'woff2');
  assert.equal(assetExt('/.nojekyll'), ''); assert.equal(assetExt('/a/.env'), ''); assert.equal(assetExt('/noext'), ''); assert.equal(assetExt('/a.b/c'), '');
  assert.deepEqual(unknownFlags(['u.json', 'k.pem', '--check-only', '--checkonly', '-x']), ['--checkonly', '-x']);
  assert.deepEqual(unknownFlags(['--no-rebuild', '--skip-worker-hash', '--check-only', '--allow-old-commit']), []);
});

test('방문자 요청 횟수 제한(tooOften): 1분에 한도까지, 넘은 뒤의 요청은 기억하지 않음', async () => {
  const { tooOften } = await import('../site/src/security.js');
  const req = (ip) => new Request('https://a.example/', { headers: { 'CF-Connecting-IP': ip } });
  const name = 'unit-' + Math.random();
  for (let i = 0; i < 3; i++) assert.equal(tooOften(name, req('2001:db8::1'), 3), false);
  for (let i = 0; i < 100; i++) assert.equal(tooOften(name, req('2001:db8::' + (i + 2)), 3), true); // 같은 /64 묶음
  assert.equal(tooOften(name, req('203.0.113.5'), 3), false); // 다른 곳은 따로
  assert.equal(tooOften('other-' + name, req('2001:db8::1'), 3), false); // 이름마다 따로
});

test('서명 도구: 다시 만든 결과와 update.json 비교 (compareBuild)', async () => {
  const { compareBuild } = await import('../tools/sign-config.mjs');
  const VJS = "// export const VERSION = '9.9.9';\nexport const VERSION = '1.0.0';\n";
  const base = () => ({
    manifest: { version: '1.0.0', compatibility_date: '2025-01-01', headers: 'H', worker: { sha256: 'w' },
      assets: [{ path: '/a.js', size: 1, sha256: 'x', cf: 'c1' }, { path: '/b.css', size: 2, sha256: 'y', cf: 'c2' }] },
    worker: 'w', headers: 'H', compat: '2025-01-01', versionJs: VJS,
    files: new Map([['/a.js', { size: 1, sha: 'x', cf: 'c1' }], ['/b.css', { size: 2, sha: 'y', cf: 'c2' }]]),
  });
  assert.equal(compareBuild(base()), '');
  const bad = (f) => { const b = base(); f(b); return compareBuild(b); };
  assert.match(bad((b) => { b.worker = 'z'; }), /^서버 코드/);
  assert.match(bad((b) => { b.manifest.assets[1] = { ...b.manifest.assets[0] }; }), /두 번/);                // 같은 파일 두 번
  assert.match(bad((b) => { b.files.delete('/b.css'); }), /정적 파일 목록/);                                // 빠진 파일
  assert.match(bad((b) => { b.files.set('/evil.js', { size: 1, sha: 'q' }); }), /evil\.js/);                // 목록에 없는 파일
  assert.match(bad((b) => { b.files.get('/a.js').size = 9; }), /a\.js/);                                     // 크기 다름
  assert.match(bad((b) => { b.files.get('/a.js').sha = 'q'; }), /a\.js/);                                    // 내용 다름
  assert.match(bad((b) => { b.files.get('/a.js').cf = 'other'; }), /a\.js/);                                  // 구분값 다름
  assert.equal(bad((b) => { b.manifest.assets.forEach((a) => delete a.cf); b.files.get('/a.js').cf = undefined; }), ''); // 구분값 없는 예전 목록
  assert.match(bad((b) => { b.headers = 'X'; }), /_headers/);
  assert.match(bad((b) => { b.manifest.headers = undefined; }), /_headers/);
  assert.match(bad((b) => { b.compat = '2024-01-01'; }), /호환 날짜/);
  assert.match(bad((b) => { b.versionJs = "// export const VERSION = '1.0.0';\n"; }), /version\.js/);          // 주석 속 값에 속지 않음
  assert.match(bad((b) => { b.manifest.version = '9.9.9'; }), /version\.js/);
  assert.match(bad((b) => { delete b.manifest.assets[1].cf; b.files.get('/b.css').cf = undefined; }), /일부 파일/); // 구분값이 일부에만
  assert.match(bad((b) => { b.versionJs = "/*\nexport const VERSION = '9.9.9';\n*/\nexport const VERSION = '1.0.0';\n"; b.manifest.version = '9.9.9'; }), /version\.js/); // 여러 줄 주석 속 가짜 줄
});

test('서명 도구: 터미널 칸 수로 자르기 (한글은 2칸)', async () => {
  const { cutWidth } = await import('../tools/sign-config.mjs');
  assert.equal(cutWidth('abc', 5), 'abc');
  assert.equal(cutWidth('abcde', 5), 'abcde');
  assert.equal(cutWidth('abcdef', 5), 'abc…');          // (… 도 2칸)
  assert.equal(cutWidth('가나다라', 5), '가…');
  assert.equal(cutWidth('가'.repeat(100), 60).length, 30);
  assert.equal(cutWidth('✅'.repeat(100), 60).length, 30); // 그림 문자·기호도 2칸
  assert.equal(cutWidth('①⌚❌'.repeat(40), 20).length, 10);
});

test('서명 도구의 update.json 모양 확인 = 사이트의 확인과 같은 결과 (서명했는데 사이트가 거부하는 일이 없게)', async () => {
  const { manifestShape } = await import('../tools/sign-config.mjs');
  const { checkManifest } = await import('../site/src/release.js');
  const ok = { version: '1.2.3', commit: 'a'.repeat(40), worker: { file: 'worker.js', sha256: 'b'.repeat(64) },
    assets: [{ path: '/assets/a.js', size: 3, sha256: 'c'.repeat(64), cf: 'd'.repeat(32) }] };
  const cases = [ok, null, 'x', { ...ok, version: '1.2' }, { ...ok, commit: 'zz' }, { ...ok, worker: { file: 'w.js', sha256: 'b'.repeat(64) } },
    { ...ok, assets: [] }, { ...ok, assets: 'x' }, { ...ok, assets: [{ ...ok.assets[0], path: '/../x' }] }, { ...ok, assets: [{ ...ok.assets[0], cf: 'zz' }] },
    { ...ok, assets: [ok.assets[0], ok.assets[0]] }, { ...ok, assets: [{ ...ok.assets[0], size: -1 }] }];
  // 설치 도우미(installer/installer.js)의 같은 확인도 (한 파일에 따로 두므로 본문을 꺼내 돌려 봄)
  const inst = readFileSync(new URL('../installer/installer.js', import.meta.url), 'utf8');
  const pre = ['PATH_RE', 'HEX64'].map((k) => (new RegExp(`^const ${k} = .+;$`, 'm').exec(inst) || [''])[0]).join('\n');
  const body = (/^function checkManifest\(m\) \{[\s\S]*?^\}$/m.exec(inst) || [''])[0];
  assert.ok(pre.includes('PATH_RE') && pre.includes('HEX64') && body, '설치 도우미에서 checkManifest 를 찾지 못함');
  const instCheck = new Function(`${pre}\n${body}\nreturn checkManifest;`)();
  for (const m of cases) {
    assert.equal(manifestShape(m), checkManifest(m), JSON.stringify(m));
    assert.equal(instCheck(m), checkManifest(m), '설치 도우미: ' + JSON.stringify(m));
  }
  assert.equal(manifestShape(ok), '');
});

test('서명 도구: .assetsignore 는 이름만 (패턴·줄 앞 공백은 wrangler 와 결과가 달라지므로 거부)', async () => {
  const { assetIgnore } = await import('../tools/sign-config.mjs');
  const a = assetIgnore('# 설명\n_headers\n.assetsignore \n\n'); // (줄 끝 공백은 떼고)
  assert.deepEqual([...a.names], ['_headers', '.assetsignore']); assert.deepEqual(a.bad, []);
  assert.deepEqual(assetIgnore('*.map\nsub/x\n!keep\na?b\n[x]\nok.txt').bad, ['*.map', 'sub/x', '!keep', 'a?b', '[x]']);
  assert.deepEqual(assetIgnore(' 앞공백.txt').bad, [' 앞공백.txt']); // (gitignore 에서는 이름의 일부라 wrangler 와 달라짐)
  // 저장소의 실제 파일은 통과
  assert.deepEqual(assetIgnore(readFileSync(new URL('../site/public/.assetsignore', import.meta.url), 'utf8')).bad, []);
});

test('서명 도구: 정적 파일 목록은 wrangler 와 같은 규칙 (이름이 같은 폴더는 그 안까지 빼고, 맨 위 _redirects 는 늘 뺌)', async () => {
  const { listAssets } = await import('../tools/sign-config.mjs');
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { relative, sep } = await import('node:path');
  const pub = tempDir(join(tmpdir(), 'assets-'));
  mkdirSync(join(pub, 'vendor')); mkdirSync(join(pub, 'assets')); mkdirSync(join(pub, 'sub'));
  for (const p of ['a.js', '_headers', '_redirects', '.assetsignore', 'vendor/x.js', 'assets/b.css', 'sub/_redirects']) writeFileSync(join(pub, p), 'x');
  const got = listAssets(pub, new Set(['_headers', '.assetsignore', 'vendor'])).map((p) => '/' + relative(pub, p).split(sep).join('/')).sort();
  assert.deepEqual(got, ['/a.js', '/assets/b.css', '/sub/_redirects']); // vendor/ 전체·_headers·.assetsignore·맨 위 _redirects 는 빠짐
  // .assetsignore 에 안 적혀 있어도 맨 위의 설정 파일 셋은 늘 빠짐 (wrangler 와 같음). 이름은 대소문자를 가리지 않음
  const rel = (list) => list.map((p) => '/' + relative(pub, p).split(sep).join('/')).sort();
  assert.deepEqual(rel(listAssets(pub, new Set())), ['/a.js', '/assets/b.css', '/sub/_redirects', '/vendor/x.js']);
  assert.deepEqual(rel(listAssets(pub, new Set(['VENDOR', 'A.JS']))), ['/assets/b.css', '/sub/_redirects']);
  // 바로가기(심볼릭 링크)가 있으면 거부 (어디에 있는지 알려 줌)
  const { symlinkSync } = await import('node:fs');
  let linked = true;
  try { symlinkSync(join(pub, 'a.js'), join(pub, 'assets', 'link.js')); } catch (e) { if (e.code !== 'EPERM') throw e; linked = false; } // (Windows 에서 바로가기를 못 만드는 설정이면 건너뜀)
  if (linked) assert.throws(() => listAssets(pub, new Set()), /바로가기.*assets[\\/]link\.js/);
});

test('서명 도구: .assetsignore 맨 앞의 보이지 않는 표시(BOM)는 떼고 읽음', async () => {
  const { assetIgnore } = await import('../tools/sign-config.mjs');
  const a = assetIgnore('\ufeff_headers\n.assetsignore\n');
  assert.deepEqual([...a.names], ['_headers', '.assetsignore']); assert.deepEqual(a.bad, []);
});

test('서명 도구: 저장소의 실제 정적 파일 수가 update.json 을 만드는 쪽과 같음', async () => {
  const { listAssets, assetIgnore } = await import('../tools/sign-config.mjs');
  const pub = fileURLToPath(new URL('../site/public/', import.meta.url));
  const ai = assetIgnore(readFileSync(new URL('../site/public/.assetsignore', import.meta.url), 'utf8'));
  const n = listAssets(pub, ai.names).length;
  // 폴더 안의 모든 파일에서 .assetsignore 에 적힌 이름의 파일(어느 폴더에 있든)만 뺀 수와 같아야 함
  const { readdirSync, lstatSync } = await import('node:fs');
  const count = (d, hit) => readdirSync(d).reduce((sum, x) => sum + (lstatSync(join(d, x)).isDirectory() ? count(join(d, x), hit) : hit(x) ? 1 : 0), 0);
  const all = count(pub, () => true);
  const ignored = count(pub, (x) => ai.names.has(x));
  assert.ok(ignored >= 3); // (_headers·.assetsignore·tinymce 의 README.txt)
  assert.equal(n, all - ignored);
});

test('서명 도구: main 의 기록에 든 커밋인지 (GitHub compare/<커밋>...main 결과 읽기)', async () => {
  const { commitInMain } = await import('../tools/sign-config.mjs');
  assert.equal(commitInMain({ status: 'identical', ahead_by: 0, behind_by: 0 }), true);  // main 의 최신 커밋
  assert.equal(commitInMain({ status: 'ahead', ahead_by: 5, behind_by: 0 }), true);      // main 에 든 예전 커밋 (실제 응답)
  assert.equal(commitInMain({ status: 'behind', ahead_by: 0, behind_by: 2 }), false);    // main 위에 얹었지만 main 에 없는 커밋 (다른 브랜치·포크)
  assert.equal(commitInMain({ status: 'diverged', ahead_by: 3, behind_by: 1 }), false);
  assert.equal(commitInMain(null), false);
});

test('서명 도구: 버전·저장소·커밋 정보가 이상한 update.json 은 인터넷에 묻기 전에 거부', async () => {
  const { spawnSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const dir = tempDir(join(tmpdir(), 'signtool-'));
  writeFileSync(join(dir, 'k.pem'), 'not a key');
  const runWith = (m) => {
    writeFileSync(join(dir, 'u.json'), JSON.stringify(m));
    return spawnSync(process.execPath, [fileURLToPath(new URL('../tools/sign-release.mjs', import.meta.url)), join(dir, 'u.json'), join(dir, 'k.pem')], { encoding: 'utf8', input: '' });
  };
  const good = { repo: 'welsya98/Personal-Website-for-Gamers-and-Writers', commit: 'a'.repeat(40), version: '1.2.3',
    worker: { file: 'worker.js', sha256: 'b'.repeat(64) }, assets: [{ path: '/a.js', size: 1, sha256: 'c'.repeat(64) }] };
  let r = runWith({ ...good, repo: 'evil/repo' });
  assert.ok(r.status === 1 && /다른 저장소/.test(r.stderr), r.stderr);
  r = runWith({ ...good, commit: 'main' });
  assert.ok(r.status === 1 && /커밋 정보가 올바르지 않습니다/.test(r.stderr), r.stderr);
  r = runWith({ ...good, version: '1.2.3\u001b[2K' });
  assert.ok(r.status === 1 && /버전 (형식이|정보가) 올바르지 않습니다/.test(r.stderr) && !r.stderr.includes('\u001b'), r.stderr);
  r = runWith({ ...good, assets: undefined }); // 파일 목록이 없으면 오래 걸리는 확인 전에 거부
  assert.ok(r.status === 1 && /파일 목록이 비어 있습니다/.test(r.stderr), r.stderr);
  // 잘못 친 선택지·같이 쓸 수 없는 선택지도 인터넷에 묻기 전에 거부
  const runArgs = (...more) => { writeFileSync(join(dir, 'u.json'), JSON.stringify(good)); return spawnSync(process.execPath, [fileURLToPath(new URL('../tools/sign-release.mjs', import.meta.url)), join(dir, 'u.json'), join(dir, 'k.pem'), ...more], { encoding: 'utf8', input: '' }); };
  r = runArgs('--checkonly');
  assert.ok(r.status === 1 && /모르는 선택지/.test(r.stderr), r.stderr);
  r = runArgs('--check-only', '--no-rebuild');
  assert.ok(r.status === 1 && /같이 쓸 수 없습니다/.test(r.stderr), r.stderr);
  r = runArgs('--check-only', '--skip-worker-hash');
  assert.ok(r.status === 1 && /같이 쓸 수 없습니다/.test(r.stderr), r.stderr);
});

test('릴리스 설명: 번호 목록은 번호로, 점·번호가 섞여도 단계대로', async () => {
  const { notesToHtml } = await import('../site/src/release.js');
  assert.equal(notesToHtml('1. 첫째\n2. 둘째'), '<ol><li>첫째</li><li>둘째</li></ol>');
  assert.equal(notesToHtml('- 가\n  1. 하나\n  2. 둘\n- 나'), '<ul><li>가<ol><li>하나</li><li>둘</li></ol></li><li>나</li></ul>');
  assert.equal(notesToHtml('- 점\n1. 번호'), '<ul><li>점</li></ul><ol><li>번호</li></ol>');
  assert.equal(notesToHtml('\n  \n'), '');
});

test('설치: 설치 열쇠가 맞을 때만 비밀번호와 로그인 서명 비밀값을 한 묶음으로 저장하고 열쇠는 지움, 다시 설치하면 비밀값도 새로 (실제 SQL)', async () => {
  const { install } = await import('../site/src/install.js');
  const { loadSite } = await import('../site/src/lib.js');
  const DB = await sqliteD1();
  const env = { DB };
  const get = (k) => (DB.raw.prepare('SELECT v FROM settings WHERE k = ?').get(k) || {}).v;
  const setKey = (v) => DB.raw.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('install_key', ?)").run(v);
  const post = async (pw, key = 'k'.repeat(32)) => {
    const body = new URLSearchParams({ password: pw, password2: pw, key });
    const request = new Request('https://site.example.workers.dev/install', { method: 'POST', body });
    const c = { request, env, url: new URL(request.url), cfg: siteConfig({}), session: { admin: false }, csrf: '', nonce: 'n', site: await loadSite(env) };
    return install(c);
  };
  DB.raw.exec('CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT)'); // 설치 도우미가 만들어 둠
  await post('first-password-1');
  assert.equal(get('admin_hash'), undefined, '설치 열쇠가 없으면 아무 열쇠로도 못 정함');
  setKey('k'.repeat(32));
  await post('first-password-1', 'x'.repeat(32));
  assert.equal(get('admin_hash'), undefined, '틀린 열쇠로는 못 정함');
  await post('first-password-1');
  assert.equal(get('install_key'), undefined, '쓴 열쇠는 지워짐');
  const hash1 = get('admin_hash'); const secret1 = get('secret');
  assert.ok(hash1 && /^[0-9a-f]{64}$/.test(secret1), '처음 설치: 비밀번호·비밀값 모두 저장');
  // 이미 설치된 뒤의 설치 요청은 아무것도 바꾸지 않음
  await post('other-password-2');
  assert.equal(get('admin_hash'), hash1);
  assert.equal(get('secret'), secret1);
  // "비밀번호를 잊었어요": 비밀번호를 지우고 다시 설치하면 비밀값도 바뀜 (예전 로그인이 모두 끊김)
  DB.raw.exec("DELETE FROM settings WHERE k = 'admin_hash'");
  await post('third-password-3');
  assert.equal(get('admin_hash'), undefined, '비밀번호를 지운 뒤에도 열쇠 없이는 못 정함');
  setKey('0123456789abcdef0123456789abcdef'); // 콘솔에서 새로 만든 열쇠
  await post('third-password-3', ' 0123456789abcdef0123456789abcdef '); // 복사하다 붙은 앞뒤 공백은 무시
  assert.notEqual(get('admin_hash'), hash1);
  assert.ok(/^[0-9a-f]{64}$/.test(get('secret')) && get('secret') !== secret1);
});

// ---------- 사진 정리: 고른 묶음만 지움 (가짜 R2 + 실제 SQL) ----------
async function cleanSetup(files) {
  const { ensurePostImages } = await import('../site/src/images.js');
  const { loadSite } = await import('../site/src/lib.js');
  const { csrfToken } = await import('../site/src/security.js');
  const DB = await sqliteD1();
  DB.raw.exec('CREATE TABLE series_info (category TEXT, name TEXT, cover TEXT)');
  DB.raw.exec('CREATE TABLE posts (id INTEGER PRIMARY KEY, category TEXT, series TEXT, is_private INTEGER DEFAULT 0)');
  const env = { DB };
  await ensurePostImages(env);
  const old = new Date(Date.now() - 10 * 86400e3).toISOString();
  const store = new Map(files.map((k) => [k, { key: k, size: 1000, uploaded: old }]));
  const deleted = [];
  const hooks = { onList: null };
  env.BUCKET = {
    list: async ({ cursor } = {}) => {
      if (hooks.onList) { const f = hooks.onList; hooks.onList = null; f(); }
      const all = [...store.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
      const start = cursor ? Number(cursor) : 0;
      const objects = all.slice(start, start + 2);
      return { objects, truncated: start + 2 < all.length, cursor: String(start + 2) };
    },
    delete: async (keys) => { for (const k of [].concat(keys)) { deleted.push(k); store.delete(k); } },
  };
  const use = (key, postId = 1) => DB.raw.prepare('INSERT INTO post_images (key, post_id, is_private) VALUES (?, ?, 0)').run(key, postId);
  const session = { admin: true, secret: 's', nonce: 'n' };
  const csrf = await csrfToken(session);
  const ctx = async (request) => ({ request, env, url: new URL(request.url), cfg: siteConfig({}), session, csrf, nonce: 'n', site: await loadSite(env) });
  const form = (picks, after = '') => new URLSearchParams([['csrf', csrf], ['after', after], ...picks.map((p) => ['pick', p])]);
  const post = async (picks, after = '') => {
    const { deletePickedImages } = await import('../site/src/settings.js');
    return deletePickedImages(await ctx(new Request('https://a.example/settings/images/delete', { method: 'POST', body: form(picks, after) })));
  };
  // 예전 화면이 옛 주소로 보낸 요청
  const postOld = async (picks) => {
    const { cleanImages } = await import('../site/src/settings.js');
    return cleanImages(await ctx(new Request('https://a.example/settings/images', { method: 'POST', body: form(picks) })));
  };
  const get = async (q = '', ua = '') => {
    const { cleanImages } = await import('../site/src/settings.js');
    return (await cleanImages(await ctx(new Request('https://a.example/settings/images' + q, { headers: ua ? { 'User-Agent': ua } : {} })))).text();
  };
  return { env, store, deleted, use, post, postOld, get, hooks, db: DB.raw };
}

test('사진 정리: 프로필·첫 화면·파비콘·표지에 쓰인 사진은 목록에 안 나옴', async () => {
  const k = (d) => `2026/01/0${d}000000_aaaaabbbbb`;
  const s = await cleanSetup([1, 2, 3, 4, 5].map((d) => k(d) + '.jpg'));
  const set = (key, v) => s.db.prepare('INSERT INTO settings (k, v) VALUES (?, ?)').run(key, v);
  set('profile_data', JSON.stringify({ html: `<img src="/uploads/${k(1)}.jpg">` }));
  set('home_html', `<p><img src="/uploads/${k(2)}.jpg"></p>`);
  set('favicon', `/uploads/${k(3)}.jpg`);
  s.db.prepare('INSERT INTO series_info (category, name, cover) VALUES (?, ?, ?)').run('c', 's', `/uploads/${k(4)}.jpg`);
  const listed = [...(await s.get()).matchAll(/name="pick" value="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(listed, [k(5)]);
});

test('헤더 이미지(라이트·다크): 쓰는 그림만 방문자에게 공개되고, 다크용을 꺼 두어도 3일이 지나도 사진 정리 목록에 안 나옴', async () => {
  const { imageVisibility } = await import('../site/src/images.js');
  const k = (d) => `2026/01/0${d}000000_aaaaabbbbb`;
  const s = await cleanSetup([1, 2, 3].map((d) => k(d) + '.png'));
  const set = (key, v) => s.db.prepare('INSERT INTO settings (k, v) VALUES (?, ?)').run(key, v);
  set('header_image', `/uploads/${k(1)}.png`);
  set('header_image_dark', `/uploads/${k(2)}.png`);
  // 다크용 켜기: 설정 없음 → 끔 → 켬
  for (const [on, dark] of [[null, 'unused'], ['0', 'unused'], ['1', 'public']]) {
    if (on !== null) s.db.prepare("INSERT OR REPLACE INTO settings (k, v) VALUES ('header_dark_on', ?)").run(on);
    const listed = [...(await s.get()).matchAll(/name="pick" value="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(listed, [k(3)]);
    assert.deepEqual(await Promise.all([1, 2, 3].map((d) => imageVisibility(s.env, k(d) + '.png'))), ['public', dark, 'unused']);
  }
  // 라이트용으로도 쓰는 그림이면 다크용을 꺼도 공개
  s.db.prepare("UPDATE settings SET v = '0' WHERE k = 'header_dark_on'").run();
  s.db.prepare("UPDATE settings SET v = ? WHERE k = 'header_image'").run(`/uploads/${k(2)}.png`);
  assert.equal(await imageVisibility(s.env, k(2) + '.png'), 'public');
});

test('이미지 묶음: 글·첫 페이지의 묶음 안 사진(중간 크기 포함)은 3일이 지나도 사진 정리 목록에 안 나옴', async () => {
  const { postImagesStmts } = await import('../site/src/images.js');
  const k = (d) => `2026/01/0${d}000000_aaaaabbbbb`;
  const img = (d) => `<img src="/uploads/${k(d)}.webp" width="2000" height="1000" srcset="/uploads/${k(d)}_m.webp 1280w, /uploads/${k(d)}.webp 2000w" alt="">`;
  const s = await cleanSetup([1, 2, 3, 4, 5].flatMap((d) => [k(d) + '.webp', k(d) + '_m.webp', k(d) + '_t.jpg']));
  await s.env.DB.batch(postImagesStmts(s.env, 1, `<div class="img-group cols-2">${img(1)}${img(2)}</div>`, null, false));
  s.db.prepare("INSERT INTO settings (k, v) VALUES ('home_html', ?)").run(`<div class="img-group webtoon">${img(3)}${img(4)}</div>`);
  assert.deepEqual([...(await s.get()).matchAll(/name="pick" value="([^"]+)"/g)].map((m) => m[1]), [k(5)]);
});

test('사진 정리: 지우기 양식은 v1.5.2가 모르는 주소로 보내고, 옛 주소로 온 요청은 고른 것이 있어도 안 지움', async () => {
  const k = '2026/01/01000000_aaaaabbbbb';
  const s = await cleanSetup([k + '.jpg', k + '_t.webp']);
  const html = await s.get();
  assert.ok(html.includes('action="/settings/images/delete"') && !html.includes('action="/settings/images"'));
  const r = await s.postOld([k]);
  assert.equal(r.headers.get('Location'), '/settings/images?stale=1');
  assert.deepEqual(s.deleted, []);
  assert.equal(s.store.size, 2);
  assert.ok((await s.get('?stale=1')).includes('「사진 정리」 페이지가 바뀌어 아무것도 지우지 않았습니다. 재시도해 주세요.'));
});

test('사진 정리: 아무것도 고르지 않으면 아무것도 안 지움', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_t.webp']);
  const r = await s.post([]);
  assert.deepEqual(s.deleted, []);
  const html = await s.get(r.headers.get('Location').slice('/settings/images'.length));
  assert.ok(html.includes('<p class="notice">선택한 사진이 없습니다.</p>') && !html.includes('을 삭제했습니다.'));
});

test('사진 정리: 고른 묶음만 지우고 고르지 않은 사진은 남음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_m.webp', '2026/01/01000000_aaaaabbbbb_t.webp', '2026/01/02000000_bbbbbccccc.png']);
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.deepEqual(s.deleted.sort(), ['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_m.webp', '2026/01/01000000_aaaaabbbbb_t.webp']);
  assert.ok(s.store.has('2026/01/02000000_bbbbbccccc.png'));
});

test('사진 정리: 원본을 골라도 쓰이는 썸네일은 남음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_m.webp', '2026/01/01000000_aaaaabbbbb_t.webp']);
  s.use('2026/01/01000000_aaaaabbbbb_t.webp'); // 글 목록 썸네일로만 쓰임
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.deepEqual(s.deleted.sort(), ['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_m.webp']);
  assert.ok(s.store.has('2026/01/01000000_aaaaabbbbb_t.webp'));
});

test('사진 정리: 원본 없는 썸네일 묶음도 목록에 나오고 고르면 지워짐', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb_m.jpg', '2026/01/01000000_aaaaabbbbb_t.jpg']);
  const html = await s.get();
  assert.ok(html.includes('value="2026/01/01000000_aaaaabbbbb"'), '목록에 묶음이 나옴');
  assert.ok(html.includes('/uploads/2026/01/01000000_aaaaabbbbb_t.jpg'), '미리보기는 _t');
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.equal(s.store.size, 0);
});

test('사진 정리: 안 쓰는 목록에 없는 묶음·형식이 다른 키는 지우지 않음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', 'backup/notes.txt', 'backup/2026.jpg']);
  s.use('2026/01/01000000_aaaaabbbbb.jpg');
  await s.post(['2026/01/01000000_aaaaabbbbb', 'backup/notes', 'backup/2026']);
  assert.deepEqual(s.deleted, []);
  const html = await s.get();
  assert.ok(!html.includes('backup/'), '형식이 다른 키는 목록에도 없음');
});

test('사진 정리: 고른 뒤 그 사이 글에 쓰인 사진은 남음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_t.webp']);
  assert.ok((await s.get()).includes('value="2026/01/01000000_aaaaabbbbb"'));
  s.use('2026/01/01000000_aaaaabbbbb.jpg');
  s.use('2026/01/01000000_aaaaabbbbb_t.webp');
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.deepEqual(s.deleted, []);
});

test('사진 정리: 원본이 쓰이고 _m 만 안 쓰이는 묶음은 목록에 안 나옴', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_m.webp', '2026/01/01000000_aaaaabbbbb_t.webp']);
  s.use('2026/01/01000000_aaaaabbbbb.jpg'); s.use('2026/01/01000000_aaaaabbbbb_t.webp');
  const html = await s.get();
  assert.ok(!html.includes('2026/01/01000000_aaaaabbbbb'));
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.deepEqual(s.deleted, []);
});

test('사진 정리: 미리보기는 쓰이는 _t 라도 씀, 100장씩 after 로 나눔', async () => {
  const files = [];
  for (let i = 0; i < 105; i++) files.push(`2026/01/01${String(i).padStart(6, '0')}_aaaaabbbbb.jpg`);
  files.push('2026/01/01000000_aaaaabbbbb_t.webp');
  const s = await cleanSetup(files);
  s.use('2026/01/01000000_aaaaabbbbb_t.webp');
  const p1 = await s.get();
  assert.equal((p1.match(/name="pick"/g) || []).length, 100);
  assert.ok(p1.includes('src="/uploads/2026/01/01000000_aaaaabbbbb_t.webp"'));
  const p2 = await s.get('?after=' + encodeURIComponent('2026/01/01000099_aaaaabbbbb'));
  assert.equal((p2.match(/name="pick"/g) || []).length, 5);
  assert.ok(p2.includes('name="pick" value="2026/01/01000100_aaaaabbbbb"') && !p2.includes('name="pick" value="2026/01/01000099_aaaaabbbbb"'));
  // 휴대폰은 30장씩
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const m1 = await s.get('', phone);
  assert.equal((m1.match(/name="pick"/g) || []).length, 30);
  assert.ok(m1.includes('after=' + encodeURIComponent('2026/01/01000029_aaaaabbbbb') + '">다음 30장'));
});

test('사진 정리: 업로더가 만들지 않는 이름은 목록에도 안 나오고 지워지지 않음', async () => {
  const s = await cleanSetup(['2026/01/backup-photo.jpg', '2026/01/01000000_aaaaa.jpg', '2026/01/01000000_ABCDEF0123.jpg',
    '2026/01/01000000_aaaaabbbbb.JPG', '2026/01/01000000_cccccddddd_t.png', '2026/01/01000000_cccccddddd.jpg']);
  const html = await s.get();
  for (const n of ['backup-photo', '01000000_aaaaa"', 'ABCDEF0123', 'aaaaabbbbb']) assert.ok(!html.includes(n), n);
  assert.ok(html.includes('src="/uploads/2026/01/01000000_cccccddddd.jpg"'), '_t.png 는 미리보기로도 안 씀');
  await s.post(['2026/01/backup-photo', '2026/01/01000000_aaaaa', '2026/01/01000000_ABCDEF0123', '2026/01/01000000_aaaaabbbbb', '2026/01/01000000_cccccddddd']);
  assert.deepEqual(s.deleted, ['2026/01/01000000_cccccddddd.jpg']);
});

test('사진 정리: 저장소 목록을 읽는 사이 다른 탭에서 저장한 글의 사진은 남음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/01000000_aaaaabbbbb_t.webp']);
  s.hooks.onList = () => { s.use('2026/01/01000000_aaaaabbbbb.jpg'); s.use('2026/01/01000000_aaaaabbbbb_t.webp'); };
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  assert.deepEqual(s.deleted, []);
});

test('사진 정리: 마지막 쪽 뒤가 비면 빈 쪽 안내와 처음으로만', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/02000000_aaaaabbbbb.jpg']);
  const html = await s.get('?after=' + encodeURIComponent('2026/01/02000000_aaaaabbbbb'));
  assert.ok(!html.includes('번째') && !html.includes('name="pick"') && !html.includes('data-img-clean'));
  assert.ok(html.includes('더 이상 정리할 사진이 없습니다.') && html.includes('href="/settings/images">처음으로'));
});

test('사진 정리: 고른 것 중 못 지운 장수를 알림', async () => {
  const a = '2026/01/01000000_aaaaabbbbb', b = '2026/01/02000000_bbbbbccccc', c = '2026/01/03000000_cccccddddd';
  const s = await cleanSetup([a + '.jpg', b + '.jpg', c + '.jpg']);
  s.use(b + '.jpg');
  const r = await s.post([a, b, '2026/01/09000000_zzzzzzzzzz']);
  const loc = r.headers.get('Location');
  assert.ok(loc.includes('deleted=1') && loc.includes('picked=3'), loc);
  const html = await s.get(loc.slice('/settings/images'.length));
  assert.ok(html.includes('사진 1장(1KB)을 삭제했습니다.'));
  assert.ok(html.includes('선택한 사진 중 2장은 글에 쓰이거나, 이미 지워져 지우지 못했습니다.'));
});

test('사진 정리: 다 지웠거나 장수가 이상하면 못 지운 안내 없음', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg']);
  for (const q of ['?deleted=2&picked=2', '?deleted=2', '?deleted=1&picked=3x', '?deleted=1&picked=-5', '?deleted=x&picked=3', '?picked=3']) {
    assert.ok(!(await s.get(q)).includes('지우지 못했습니다'), q);
  }
  const zero = await s.get('?deleted=0&picked=2&bytes=0');
  assert.ok(zero.includes('선택한 사진 중 2장은') && !zero.includes('을 삭제했습니다.'), '0장이면 못 지운 안내만');
});

test('사진 정리: 지우고 돌아온 쪽이 비면 첫 쪽을 보임 (지운 안내는 남음)', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/02000000_bbbbbccccc.jpg']);
  const r = await s.post(['2026/01/02000000_bbbbbccccc'], '2026/01/01000000_aaaaabbbbb');
  const html = await s.get(r.headers.get('Location').slice('/settings/images'.length));
  assert.ok(html.includes('사진 1장(1KB)을 삭제했습니다.'));
  assert.ok(html.includes('name="pick" value="2026/01/01000000_aaaaabbbbb"'));
  assert.ok(html.includes('name="after" value=""'));
  assert.ok(!html.includes('더 이상 정리할 사진이 없습니다.') && !html.includes('처음으로'));
});

test('사진 정리: 지우고 돌아왔는데 남은 사진이 없으면 정리할 사진이 없다는 안내', async () => {
  const s = await cleanSetup(['2026/01/01000000_aaaaabbbbb.jpg', '2026/01/02000000_bbbbbccccc.jpg']);
  await s.post(['2026/01/01000000_aaaaabbbbb']);
  const r = await s.post(['2026/01/02000000_bbbbbccccc'], '2026/01/01000000_aaaaabbbbb');
  const html = await s.get(r.headers.get('Location').slice('/settings/images'.length));
  assert.ok(html.includes('사진 1장(1KB)을 삭제했습니다.') && html.includes('정리할 사진이 없습니다.') && !html.includes('더 이상'));
});

test('화면 JS: 예전 아이폰이 못 읽는 문법(?? ?. replaceChildren) 없음 (하나라도 있으면 파일 전체가 안 읽힘)', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../site/public/assets/', import.meta.url);
  const modern = readdirSync(dir).filter((f) => f.endsWith('.js'))
    .filter((f) => /\?\?|\?\.[a-zA-Z_$(\[]|replaceChildren/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(modern, []);
});

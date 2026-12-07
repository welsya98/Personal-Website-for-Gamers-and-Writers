// 업데이트 파일 목록(update.json) 만들기 — GitHub Actions(release.yml)가 실행함
// 사용: node tools/build-manifest.mjs --version 2.0.0 --commit <40자리 커밋> --repo 소유자/이름 --worker <묶은 worker.js> --out <폴더>
// 정적 파일(site/public)마다 경로·크기·SHA-256 을, 묶은 서버 코드(worker.js)의 SHA-256 을 적음.
// 이 파일에 배포자가 서명하면(sign-release.mjs), 사이트는 받아 온 파일의 지문이 여기 적힌 것과 같을 때만 씀
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { assetIgnore } from './sign-config.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
for (const k of ['version', 'commit', 'repo', 'worker', 'out']) if (!args[k]) { console.error(`--${k} 가 필요합니다`); process.exit(1); }

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = join(ROOT, 'site', 'public');
const sha = (b) => createHash('sha256').update(b).digest('hex');

// .assetsignore 에 적힌 이름(줄마다 하나, # 은 설명)은 정적 파일로 올리지 않음 (파일 이름 일치만: 패턴은 거부 — sign-config.mjs 의 assetIgnore)
const ai = assetIgnore(readFileSync(join(PUBLIC, '.assetsignore'), 'utf8'));
if (ai.bad.length) { console.error(`site/public/.assetsignore 에는 파일 이름만 적을 수 있습니다 (패턴 불가): ${ai.bad.join(', ')}`); process.exit(1); }
const ignore = ai.names;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return walk(p);
    return ignore.has(name) ? [] : [p];
  });
}
// Cloudflare 정적 파일 구분값: wrangler 와 같은 방식(BLAKE3(base64 내용 + 확장자) 앞 32자리).
// 같은 값을 쓰면 `npx wrangler deploy` 로 올린 파일을 버튼 업데이트가 다시 올리지 않음 (바뀐 파일만 올림)
const { blake3 } = createRequire(join(ROOT, 'site', 'package.json'))('hash-wasm');
const wranglerHash = async (b, path) => (await blake3(b.toString('base64') + (/\.([^./]+)$/.exec(path) || ['', ''])[1])).slice(0, 32);

const assets = (await Promise.all(walk(PUBLIC).map(async (p) => {
  const b = readFileSync(p);
  const path = '/' + relative(PUBLIC, p).split(sep).join('/');
  return { path, size: b.length, sha256: sha(b), cf: await wranglerHash(b, path) };
}))).sort((a, b) => (a.path < b.path ? -1 : 1));

const toml = readFileSync(join(ROOT, 'site', 'wrangler.toml'), 'utf8');
const compat = (/^compatibility_date\s*=\s*"([^"]+)"/m.exec(toml) || [])[1];
const workerBytes = readFileSync(args.worker);
const headersFile = join(PUBLIC, '_headers');

const manifest = {
  version: args.version,
  repo: args.repo,
  commit: args.commit,
  compatibility_date: compat,
  worker: { file: 'worker.js', size: workerBytes.length, sha256: sha(workerBytes) },
  headers: existsSync(headersFile) ? readFileSync(headersFile, 'utf8') : '',
  assets,
};
mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, 'update.json'), JSON.stringify(manifest, null, 1) + '\n');
copyFileSync(args.worker, join(args.out, 'worker.js'));
console.log(`update.json: 버전 ${manifest.version}, 정적 파일 ${assets.length}개, 서버 코드 ${workerBytes.length} 바이트`);

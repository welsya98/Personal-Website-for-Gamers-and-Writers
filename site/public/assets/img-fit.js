// 사진 묶음 2열·3열: 한 줄의 사진 높이가 같아지게 폭을 비율대로 나눔.
// 서버(글 화면)와 편집기가 같이 씀. 저장된 글은 그대로 두고 보여 줄 때만 계산
const GAP = 6;    // entry.css 의 .img-group gap 과 같게
const MIN = 0.15; // 한 장이 줄 폭의 이만큼도 안 되면 그 줄은 똑같은 폭으로

// 크기를 알 수 없거나 직접 넣은 style 이 있으면 null
export function imgSize(width, height, style) {
  const ok = (v) => /^[1-9]\d{0,4}$/.test(v || '');
  return ok(width) && ok(height) && !style ? { w: +width, h: +height } : null;
}

// .02px 는 반올림 때문에 다음 줄로 밀리는 것을 막음
const part = (n, share) => `calc((100% - ${GAP * (n - 1)}px) * ${+share.toFixed(5)} - .02px)`;

function rows(sizes, cols) {
  const out = [];
  let fitted = false;
  for (let i = 0; i < sizes.length; i += cols) {
    const row = sizes.slice(i, i + cols), n = row.length;
    if (n === 1 && row[0]) { // 남은 한 장: 한 장 첨부와 같은 크기
      out.push([`min(100%, ${row[0].w}px)`, '0px']);
      fitted = true;
      continue;
    }
    const r = row.every(Boolean) ? row.map((s) => s.w / s.h) : [];
    const sum = r.reduce((a, b) => a + b, 0);
    if (r.length && Math.min(...r) / sum >= MIN) {
      r.forEach((v) => out.push([part(n, v / sum), '0px']));
      fitted = true;
    } else {
      row.forEach((s, k) => out.push([part(cols, 1 / cols), k === n - 1 && n < cols ? 'auto' : '0px']));
    }
  }
  return { out, fitted };
}

// 사진마다 넣을 CSS 변수. 새로 나눌 줄이 하나도 없으면 null
export function fitStyles(sizes, cols) {
  const pc = rows(sizes, cols), phone = cols === 3 ? rows(sizes, 2) : pc;
  if (!pc.fitted && !phone.fitted) return null;
  return pc.out.map(([w, m], i) => `--w:${w};--m:${m};--pw:${phone.out[i][0]};--pm:${phone.out[i][1]}`);
}

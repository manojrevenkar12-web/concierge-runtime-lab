// Small SVG charts for the README. Plain SVG, no dependencies, readable in GitHub's light and dark
// themes (fixed white card background).

const INK = "#1d2433";
const MUTED = "#6b7280";
const GRID = "#e5e7eb";
export const COLORS = {
  runtime: "#0f766e",
  baseline: "#c2410c",
  ablation: "#64748b",
  accent: "#1d4ed8",
  warn: "#b91c1c",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const card = (w: number, h: number, body: string, title: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="Inter, Segoe UI, Helvetica, Arial, sans-serif">` +
  `<rect width="${w}" height="${h}" rx="10" fill="#ffffff" stroke="${GRID}"/>` +
  `<text x="20" y="30" font-size="15" font-weight="600" fill="${INK}">${esc(title)}</text>${body}</svg>\n`;

export function barChart(
  title: string,
  rows: { label: string; value: number; color: string; note?: string }[],
  opts: { max?: number; format: (v: number) => string; width?: number },
): string {
  const w = opts.width ?? 760;
  const left = 250;
  const right = 90;
  const rowH = 26;
  const top = 50;
  const h = top + rows.length * rowH + 20;
  const max = opts.max ?? Math.max(...rows.map((r) => r.value), 1e-9);
  const scale = (v: number) => ((w - left - right) * v) / max;
  let body = "";
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    body += `<text x="${left - 10}" y="${y + 15}" font-size="12" text-anchor="end" fill="${INK}">${esc(r.label)}</text>`;
    body += `<rect x="${left}" y="${y + 3}" width="${Math.max(1.5, scale(r.value))}" height="16" rx="3" fill="${r.color}"/>`;
    body += `<text x="${left + scale(r.value) + 6}" y="${y + 15}" font-size="12" fill="${INK}">${esc(opts.format(r.value))}${r.note ? ` <tspan fill="${MUTED}">${esc(r.note)}</tspan>` : ""}</text>`;
  });
  return card(w, h, body, title);
}

export function scatter(
  title: string,
  points: { label: string; x: number; y: number; color: string }[],
  opts: {
    xLabel: string;
    yLabel: string;
    xFormat: (v: number) => string;
    yFormat: (v: number) => string;
    logX?: boolean;
  },
): string {
  const w = 760;
  const h = 380;
  const l = 70;
  const r = 30;
  const t = 50;
  const b = 50;
  const xs = points.map((p) => (opts.logX ? Math.log10(p.x) : p.x));
  const ys = points.map((p) => p.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const padX = (x1 - x0) * 0.08 || 1;
  const padY = (y1 - y0) * 0.1 || 0.01;
  const sx = (v: number) =>
    l + ((w - l - r) * ((opts.logX ? Math.log10(v) : v) - (x0 - padX))) / (x1 - x0 + 2 * padX);
  const sy = (v: number) => h - b - ((h - t - b) * (v - (y0 - padY))) / (y1 - y0 + 2 * padY);
  let body = `<line x1="${l}" y1="${h - b}" x2="${w - r}" y2="${h - b}" stroke="${GRID}"/><line x1="${l}" y1="${t}" x2="${l}" y2="${h - b}" stroke="${GRID}"/>`;
  body += `<text x="${(l + w - r) / 2}" y="${h - 14}" font-size="12" text-anchor="middle" fill="${MUTED}">${esc(opts.xLabel)}</text>`;
  body += `<text x="16" y="${(t + h - b) / 2}" font-size="12" text-anchor="middle" fill="${MUTED}" transform="rotate(-90 16 ${(t + h - b) / 2})">${esc(opts.yLabel)}</text>`;
  for (let k = 0; k <= 4; k++) {
    const yv = y0 - padY + ((y1 - y0 + 2 * padY) * k) / 4;
    body += `<text x="${l - 8}" y="${sy(yv) + 4}" font-size="11" text-anchor="end" fill="${MUTED}">${esc(opts.yFormat(yv))}</text>`;
    body += `<line x1="${l}" y1="${sy(yv)}" x2="${w - r}" y2="${sy(yv)}" stroke="${GRID}" stroke-dasharray="2 4"/>`;
  }
  const placed: { x: number; y: number }[] = [];
  for (const p of points) {
    const x = sx(p.x);
    const y = sy(p.y);
    let ly = y - 9;
    while (placed.some((q) => Math.abs(q.x - x) < 120 && Math.abs(q.y - ly) < 13)) ly -= 13;
    placed.push({ x, y: ly });
    body += `<circle cx="${x}" cy="${y}" r="6" fill="${p.color}" stroke="#fff" stroke-width="2"/>`;
    body += `<text x="${x + 9}" y="${ly}" font-size="11" fill="${INK}">${esc(p.label)} <tspan fill="${MUTED}">${esc(opts.xFormat(p.x))}</tspan></text>`;
  }
  return card(w, h, body, title);
}

export function stacked(
  title: string,
  days: number[],
  series: { label: string; values: number[]; color: string }[],
  marker?: { day: number; label: string },
): string {
  const w = 760;
  const h = 300;
  const l = 50;
  const r = 20;
  const t = 50;
  const b = 50;
  const n = days.length;
  const bw = (w - l - r) / Math.max(1, n);
  let body = "";
  days.forEach((d, i) => {
    let acc = 0;
    for (const s of series) {
      const v = s.values[i] ?? 0;
      const y = t + (h - t - b) * (1 - acc - v);
      body += `<rect x="${l + i * bw + 1}" y="${y}" width="${bw - 2}" height="${(h - t - b) * v}" fill="${s.color}"/>`;
      acc += v;
    }
    if (i % 7 === 0)
      body += `<text x="${l + i * bw}" y="${h - b + 16}" font-size="11" fill="${MUTED}">day ${d}</text>`;
  });
  if (marker) {
    const i = days.findIndex((d) => d >= marker.day);
    const x = l + Math.max(0, i) * bw;
    body += `<line x1="${x}" y1="${t - 6}" x2="${x}" y2="${h - b}" stroke="${COLORS.warn}" stroke-width="2" stroke-dasharray="4 3"/>`;
    body += `<text x="${x + 6}" y="${t + 4}" font-size="11" fill="${COLORS.warn}">${esc(marker.label)}</text>`;
  }
  series.forEach((s, i) => {
    body += `<rect x="${l + i * 110}" y="${h - 22}" width="10" height="10" fill="${s.color}"/><text x="${l + i * 110 + 15}" y="${h - 13}" font-size="11" fill="${INK}">${esc(s.label)}</text>`;
  });
  return card(w, h, body, title);
}

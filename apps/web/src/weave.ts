// The house pattern language: a saree is drafted on point paper, one square per thread crossing. A draft here is that
// grid: each cell holds which thread shows (0 ground, 1 zari, 2 contrast). Cloth.tsx weaves drafts with WebGL.
export type Band = { role: string; seed: string; broken?: boolean };
export type Draft = { cols: number; rows: number; cells: Uint8Array; grounds: [string, string][]; bandRows: number; broken: boolean[] };

// Two-tone Kanjeevaram pairings (warp, weft): the cloth shifts between them as light moves.
export const GROUNDS: [string, string][] = [
  ['#7c0f45', '#d11a68'], // rani
  ['#04363d', '#12808a'], // mayil (peacock)
  ['#1f1f6b', '#5146b8'], // neelam
  ['#5a1020', '#b4252f'], // arakku
  ['#0d4a2c', '#2a9150'], // kili pachai
];
const ROLE_GROUND: Record<string, number> = { weaver: 3, 'dye-house': 2, wholesaler: 1, retailer: 0 };

export function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

// Mango (paisley) motif, the one bitmap worth drawing by hand.
const BUTA = [
  '......11...',
  '....11..1..',
  '...1.....1.',
  '..1..222.1.',
  '..1.2222.1.',
  '.1.22.22.1.',
  '.1.22222.1.',
  '1..2222..1.',
  '1..222..1..',
  '1......1...',
  '.1...11....',
  '..111......',
];

type Motif = (x: number, y: number, h: number, v: number) => number;
const mod = (a: number, n: number) => ((a % n) + n) % n;

const temple: Motif = (x, y, h, v) => {
  const p = 14 + (v % 3) * 4;
  const d = Math.abs(mod(x, p) - p / 2);
  const reach = Math.min(h - 4, 18) - Math.floor(d) * 2;
  if (y < reach) return mod(y + Math.floor(d), 5) === 4 ? 0 : 1;
  return mod(x, p) === p / 2 && y > h * 0.62 && y < h - 4 && y % 3 ? 2 : 0;
};
const bandhani: Motif = (x, y, _h, v) => {
  const p = 9 + (v % 3);
  const dx = mod(x + (Math.floor(y / p) % 2) * Math.floor(p / 2), p) - Math.floor(p / 2);
  const r = Math.abs(dx) + Math.abs(mod(y, p) - Math.floor(p / 2));
  return r === 3 ? 1 : r === 0 ? 2 : 0;
};
const lattice: Motif = (x, y, _h, v) => {
  const p = 22 + (v % 3) * 4;
  const r = Math.abs(mod(x, p) - p / 2) + Math.abs(mod(y, p) - p / 2);
  return r === p / 2 || r === p / 2 - 2 ? 1 : r < 5 ? 2 : r === 7 ? 1 : 0;
};
const buta: Motif = (x, yy, h, v) => {
  // Only whole rows of mangoes, centred in the band.
  const n = Math.max(1, Math.floor(h / 17));
  const y = yy - Math.max(0, Math.floor((h - n * 17) / 2));
  if (y < 0 || y >= n * 17) return 0;
  const px = 19 + (v % 3) * 2;
  const row = Math.floor(y / 17);
  const cx = mod(x + (row % 2) * Math.floor(px / 2), px);
  const cy = mod(y, 17) - 2;
  return Number((BUTA[cy]?.[row % 2 ? 10 - cx : cx] ?? '.').replace('.', '0'));
};
const MOTIFS: Record<string, Motif> = { weaver: temple, 'dye-house': bandhani, wholesaler: lattice, retailer: buta };

// Same bands in, same cloth out: the pattern is a fingerprint of the custody record.
export function draft(cols: number, bandRows: number, bands: Band[]): Draft {
  const rows = bandRows * bands.length;
  const cells = new Uint8Array(cols * rows);
  bands.forEach((b, i) => {
    const v = hash(b.seed);
    const motif = MOTIFS[b.role] ?? lattice;
    for (let y = 0; y < bandRows; y++) {
      const edge = Math.min(y, bandRows - 1 - y);
      for (let x = 0; x < cols; x++) {
        // A zari line closes each band; the motif sits between.
        cells[(i * bandRows + y) * cols + x] = edge === 1 ? 1 : edge < 3 ? 0 : motif(x + (v % 97), y - 3, bandRows - 6, v >>> 8);
      }
    }
  });
  return {
    cols,
    rows,
    cells,
    bandRows,
    grounds: bands.map((b) => GROUNDS[ROLE_GROUND[b.role] ?? hash(b.seed) % GROUNDS.length]),
    broken: bands.map((b) => !!b.broken),
  };
}

const ROLES = Object.keys(MOTIFS);
// A flat point-paper swatch for things without a photo (2D canvas: pages show dozens, WebGL contexts are scarce).
export function paintSwatch(canvas: HTMLCanvasElement, seed: string) {
  const n = 48;
  const h = hash(seed);
  const d = draft(n, n, [{ role: ROLES[h % 4], seed }]);
  const [warp, weft] = GROUNDS[(h >>> 4) % GROUNDS.length];
  canvas.width = canvas.height = n;
  const ctx = canvas.getContext('2d')!;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const c = d.cells[y * n + x];
      ctx.fillStyle = c === 1 ? '#e2b04a' : c === 2 ? '#f6e7c4' : (x + y) % 2 ? warp : weft;
      ctx.fillRect(x, y, 1, 1);
    }
  }
}

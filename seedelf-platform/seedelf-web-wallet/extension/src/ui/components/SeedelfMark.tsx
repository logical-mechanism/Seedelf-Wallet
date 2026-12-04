// A Seedelf's round picture (the owner, 2026-12-03): drawn from its name alone, the same on every screen and in every
// wallet, so each Seedelf has its own instead of a letter several share. Made here, from nothing but the name: no
// image, no request, no library.
//
// A picture, never proof. Anyone can mint Seedelf after Seedelf until one draws like another's, and a picture holds
// far fewer choices than a name, so wherever one stands for a Seedelf, the words beside it still say which: its
// contact's name, or its tag with its last sixteen and index.

/**
 * The hues a picture takes, far enough apart to tell at a glance on the wallet's dark ground: a hue picked from the whole
 * circle put two names in yellows no one tells apart.
 */
export const HUES = [0, 25, 50, 120, 160, 190, 215, 250, 285, 320] as const;

/** Cells across the grid; the left three columns are drawn and mirrored to the right. */
const GRID = 5;
const HALF = Math.ceil(GRID / 2);

/**
 * Two 32-bit numbers from a text (cyrb53's mixing). Not a hash to rest anything on: only a way to spread names that
 * share most of their characters (two Seedelfs minted in one transaction differ in one byte) to unlike pictures.
 */
export function mix(text: string): [number, number] {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return [h1 >>> 0, h2 >>> 0];
}

export interface MarkDesign {
  /** The cells drawn, row by row, `GRID` × `GRID`, mirrored about the middle column. */
  cells: boolean[];
  /** The picture's hue, one of `HUES`. */
  hue: number;
  /** Which of two shades the cells take. */
  shade: 0 | 1;
}

/**
 * What a Seedelf's picture draws, from its name (asset name, hex; case folded, so one name draws one picture). At least
 * four cells and never all of them, so no picture is an empty disc or a full square.
 */
export function markDesign(name: string): MarkDesign {
  const [a, b] = mix(name.toLowerCase());
  const bits = GRID * HALF;
  let pattern = a & ((1 << bits) - 1);
  const count = (p: number) => p.toString(2).split("1").length - 1;
  // Too few or every cell: the other number's bits in their place, then a fixed pattern's.
  if (count(pattern) < 4 || count(pattern) === bits) pattern = b & ((1 << bits) - 1);
  if (count(pattern) < 4 || count(pattern) === bits) pattern = 0b101010110101011;
  const cells: boolean[] = [];
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const half = col < HALF ? col : GRID - 1 - col;
      cells.push(((pattern >>> (row * HALF + half)) & 1) === 1);
    }
  }
  return { cells, hue: HUES[(b >>> 8) % HUES.length]!, shade: ((b >>> 4) & 1) as 0 | 1 };
}

/**
 * The picture, `size` px across. Decorative (aria-hidden): the name beside it is what a screen reader says, and what
 * tells the user which Seedelf it is.
 */
export function SeedelfMark({ name, size = 40, className }: { name: string; size?: number; className?: string }) {
  const { cells, hue, shade } = markDesign(name);
  // The grid fills the middle of the disc, so its corners stay inside the circle.
  const cell = 5;
  const start = (40 - GRID * cell) / 2;
  const fill = shade === 0 ? `hsl(${hue} 62% 62%)` : `hsl(${hue} 48% 72%)`;
  return (
    <svg
      className={className ? `seedelf-mark ${className}` : "seedelf-mark"}
      width={size}
      height={size}
      viewBox="0 0 40 40"
      aria-hidden="true"
      focusable="false"
      data-testid="seedelf-mark"
    >
      <circle cx="20" cy="20" r="20" fill={`hsl(${hue} 32% 19%)`} />
      {cells.map((on, i) =>
        on ? (
          <rect
            key={i}
            x={start + (i % GRID) * cell}
            y={start + Math.floor(i / GRID) * cell}
            width={cell}
            height={cell}
            rx="1"
            fill={fill}
          />
        ) : null,
      )}
    </svg>
  );
}

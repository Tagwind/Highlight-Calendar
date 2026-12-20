/** Theme colors, so confetti follows the theme. */
export const DEFAULT_CONFETTI_COLORS: readonly string[] = [
  'var(--accent)',
  'var(--danger)',
  'var(--text-secondary)',
  'color-mix(in srgb, var(--accent) 55%, white)',
];

/**
 * One thrown piece: either a small colored shape or an emoji. Distances are in rem, or with `area` in percent of the
 * area's width (dx) and height (up, down); the stylesheet of hl-confetti turns them into a throw.
 */
export interface ConfettiPiece {
  ox: string; // where along the bottom edge it is thrown from
  dx: number; // how far it drifts sideways (toward the middle)
  up: number; // how high it goes (negative = up)
  down: number; // where it ends up relative to where it started
  /** Distances are percent of the area (true) instead of rem (false). */
  area: boolean;
  spin: number; // degrees turned by the time it lands
  delay: number; // seconds before the first throw
  /** The character to show; null for a colored shape. */
  emoji: string | null;
  /** Emoji only: font size in rem. */
  size: number | null;
  /** Shape only: width and height in px. */
  w: number | null;
  h: number | null;
  /** Shape only: a dot instead of a rectangle. */
  round: boolean;
  /** Shape only: any CSS color. */
  color: string | null;
}

export interface ConfettiOptions {
  /** How many colored shapes to throw. Default 32. */
  count?: number;
  /** Colors the shapes are picked from. Default: theme colors. */
  colors?: readonly string[];
  /** Emojis to throw as well. They are used in turn, so each one shows up when emojiCount allows. */
  emojis?: readonly string[];
  /** How many emoji pieces to throw (only when emojis is not empty). Default 10. */
  emojiCount?: number;
  /**
   * Throw from one point (a small pop, both ways) instead of from both bottom corners (a big throw toward the
   * middle). Where the point is is up to the caller; `ox` is left at 50%.
   */
  burst?: boolean;
  /**
   * Corner throws only: throw across the whole area (past the middle and up near the top) instead of a fixed
   * distance out of the corners. Distances become a share of the area's size, so it fills any screen.
   */
  spread?: boolean;
}

const rand = (min: number, max: number) => min + Math.random() * (max - min);
const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0);

/**
 * Plans a throw from both bottom corners: every piece gets its own strength, drift, spin, delay and look.
 * Random each call, so call it again for a fresh throw.
 */
export function throwConfetti(options: ConfettiOptions = {}): ConfettiPiece[] {
  const { count = 32, colors = DEFAULT_CONFETTI_COLORS, emojis = [], emojiCount = 10, burst = false } = options;
  const spread = !burst && !!options.spread;
  const palette = colors.length ? colors : DEFAULT_CONFETTI_COLORS;
  const shapeTotal = whole(count);
  const emojiTotal = emojis.length ? whole(emojiCount) : 0;
  const firstEmoji = Math.floor(Math.random() * Math.max(emojis.length, 1));

  return Array.from({ length: shapeTotal + emojiTotal }, (_, i) => {
    const fromLeft = i % 2 === 0;
    const isEmoji = i >= shapeTotal;
    const size = rand(6, 11);
    const away = fromLeft ? 1 : -1;
    return {
      ox: burst ? '50%' : fromLeft ? '6%' : '94%',
      // Spread: from a little way out to well past the middle (percent of the width), and up to near the top
      dx: away * (burst ? rand(0.5, 7) : spread ? rand(8, 85) : rand(2, 15)),
      up: burst ? -rand(4, 10) : spread ? -rand(35, 92) : -rand(9, 20),
      // A pop from a button falls past where it started; a throw from the bottom lands near it
      down: burst ? rand(4, 12) : spread ? rand(2, 5) : rand(2, 4),
      area: spread,
      // Emoji turn less than shapes, so they stay recognisable
      spin: (Math.random() < 0.5 ? -1 : 1) * (isEmoji ? rand(90, 400) : rand(360, 1080)),
      // A big throw keeps coming a little longer, so it reads as a stream rather than one puff
      delay: rand(0, spread ? 0.7 : 0.35),
      emoji: isEmoji ? emojis[(firstEmoji + i - shapeTotal) % emojis.length] : null,
      size: isEmoji ? rand(1.2, 2) : null,
      w: isEmoji ? null : size,
      h: isEmoji ? null : Math.random() < 0.3 ? size : size * rand(1.3, 2),
      round: !isEmoji && Math.random() < 0.25,
      color: isEmoji ? null : palette[Math.floor(Math.random() * palette.length)],
    };
  });
}

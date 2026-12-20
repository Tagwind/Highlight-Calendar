import { DEFAULT_CONFETTI_COLORS, throwConfetti } from './confetti';

describe('throwConfetti', () => {
  it('throws 32 colored shapes by default and no emoji', () => {
    const pieces = throwConfetti();
    expect(pieces).toHaveLength(32);
    expect(pieces.every((p) => p.emoji === null && p.color !== null && p.w !== null && p.h !== null)).toBe(true);
  });

  it('throws emoji as well as shapes, using each emoji in turn', () => {
    const emojis = ['🎈', '✨', '🥳'];
    const pieces = throwConfetti({ count: 5, emojis, emojiCount: 6 });
    const thrownEmoji = pieces.filter((p) => p.emoji !== null);
    expect(pieces).toHaveLength(11);
    expect(thrownEmoji).toHaveLength(6);
    expect(new Set(thrownEmoji.map((p) => p.emoji))).toEqual(new Set(emojis));
    expect(thrownEmoji.every((p) => p.size !== null && p.color === null && p.w === null)).toBe(true);
  });

  it('can throw emoji only', () => {
    const pieces = throwConfetti({ count: 0, emojis: ['❤️'], emojiCount: 4 });
    expect(pieces).toHaveLength(4);
    expect(pieces.every((p) => p.emoji === '❤️')).toBe(true);
  });

  it('ignores emojiCount when there are no emojis', () => {
    expect(throwConfetti({ count: 3, emojiCount: 10 })).toHaveLength(3);
  });

  it('treats negative or invalid counts as none', () => {
    expect(throwConfetti({ count: -4 })).toHaveLength(0);
    expect(throwConfetti({ count: NaN })).toHaveLength(0);
  });

  it('uses the given colors, or the theme colors when none are given', () => {
    expect(new Set(throwConfetti({ count: 20, colors: ['red'] }).map((p) => p.color))).toEqual(new Set(['red']));
    const fallback = throwConfetti({ count: 20, colors: [] });
    expect(fallback.every((p) => p.color !== null && DEFAULT_CONFETTI_COLORS.includes(p.color))).toBe(true);
  });

  it('throws from both bottom corners, toward the middle', () => {
    const pieces = throwConfetti({ count: 20 });
    expect(pieces.filter((p) => p.ox === '6%').every((p) => p.dx > 0)).toBe(true);
    expect(pieces.filter((p) => p.ox === '94%').every((p) => p.dx < 0)).toBe(true);
    expect(new Set(pieces.map((p) => p.ox))).toEqual(new Set(['6%', '94%']));
    expect(pieces.every((p) => p.up < 0 && p.down > 0)).toBe(true);
  });

  it('measures in rem by default, and in shares of the area when spread', () => {
    expect(throwConfetti({ count: 10 }).every((p) => !p.area)).toBe(true);
    const spread = throwConfetti({ count: 40, spread: true });
    expect(spread.every((p) => p.area && Math.abs(p.dx) <= 85 && p.up < 0 && p.up >= -92)).toBe(true);
    expect(spread.filter((p) => p.ox === '6%').every((p) => p.dx > 0)).toBe(true);
    expect(spread.filter((p) => p.ox === '94%').every((p) => p.dx < 0)).toBe(true);
    // A pop from one point ignores spread
    expect(throwConfetti({ count: 10, burst: true, spread: true }).every((p) => !p.area)).toBe(true);
  });

  it('is different every time', () => {
    expect(throwConfetti({ count: 5 })).not.toEqual(throwConfetti({ count: 5 }));
  });
});

import { Component, computed, input } from '@angular/core';

/** A point in px from the top left of the area hl-confetti fills. */
export interface ConfettiOrigin {
  x: number;
  y: number;
}
import { DEFAULT_CONFETTI_COLORS, throwConfetti } from '../../utils/confetti';

/**
 * Confetti, and optionally emojis, thrown up from the bottom corners of whatever it sits in. It fills its nearest
 * positioned parent (give that parent position: relative) and ignores clicks. A fresh random throw happens each time
 * `active` turns on; while it is off nothing is drawn.
 *   <hl-confetti [active]="open()" />
 *   <hl-confetti [active]="open()" [emojis]="['🎈', '✨']" [emojiCount]="8" />
 *   <hl-confetti [emojis]="['❤️']" [count]="0" [repeat]="false" />   emojis only, thrown once
 *   <hl-confetti [origin]="{ x: 120, y: 80 }" [repeat]="false" />    a pop from one point, falling past it
 *   <hl-confetti [fade]="true" [repeat]="false" />                    pieces fade away as they fall
 *   <hl-confetti [spread]="true" [count]="160" />                     a big throw that fills the whole area
 */
@Component({
  selector: 'hl-confetti',
  templateUrl: './confetti.html',
  styleUrl: './confetti.scss',
  host: {
    'aria-hidden': 'true',
    '[style.--iterations]': "repeat() ? 'infinite' : 1",
    '[style.--oy]': "origin() ? origin()!.y + 'px' : null",
    '[class.fade]': 'fade()',
  },
})
export class Confetti {
  /** Throws while true. */
  readonly active = input(true);
  /** How many colored shapes to throw. 0 for none. */
  readonly count = input(32);
  /** Any CSS colors for the shapes. Defaults to the theme colors. */
  readonly colors = input<readonly string[]>(DEFAULT_CONFETTI_COLORS);
  /** Emojis to throw as well as the shapes. */
  readonly emojis = input<readonly string[]>([]);
  /** How many emoji pieces to throw (when emojis is not empty). */
  readonly emojiCount = input(10);
  /** Throw again every few seconds (true), or just once (false). */
  readonly repeat = input(true);
  /** Pieces fade away as they fall, instead of landing and staying until the throw ends. */
  readonly fade = input(false);
  /** Pop from this point instead of throwing from the bottom corners. */
  readonly origin = input<ConfettiOrigin | null>(null);
  /** Throw across the whole area (past the middle, up near the top) instead of just out of the corners. */
  readonly spread = input(false);

  /** Where each piece starts across: the origin's x, or the piece's own corner. */
  protected startX(piece: { ox: string }): string {
    const origin = this.origin();
    return origin ? `${origin.x}px` : piece.ox;
  }

  // Recomputed when active flips on or an input changes, which is what makes each throw different
  protected readonly pieces = computed(() =>
    this.active()
      ? throwConfetti({
          count: this.count(),
          colors: this.colors(),
          emojis: this.emojis(),
          emojiCount: this.emojiCount(),
          burst: this.origin() !== null,
          spread: this.spread(),
        })
      : [],
  );
}

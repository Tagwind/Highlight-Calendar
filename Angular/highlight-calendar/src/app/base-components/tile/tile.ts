import { booleanAttribute, Component, input } from '@angular/core';
import { Icon } from '../../icon';

/**
 * A square, tappable tile: an icon over a label, with an optional caption below.
 * Listen with (click), as with hl-button. Anything placed inside the tag shows under the caption.
 * A `wide` tile is a short bar instead of a square: the icon beside the label and caption. It fills whatever
 * width it is given, e.g. a whole row of a grid of tiles.
 * A `compact` tile is a small, borderless button (a smaller icon over a short label) for rows of them inside a card.
 */
@Component({
  selector: 'hl-tile',
  imports: [Icon],
  templateUrl: './tile.html',
  styleUrl: './tile.scss',
  host: {
    '[style.pointer-events]': 'disabled() ? "none" : null',
    '[style.--tile-color]': 'color() || null',
    '[class.hl-tile--wide]': 'wide()',
    '[class.hl-tile--compact]': 'compact()',
  },
})
export class Tile {
  icon = input<string>();
  label = input.required<string>();
  /** A short line under the label, e.g. "3 due today". */
  caption = input<string>();
  /** Tints the icon; any CSS color. Defaults to the theme's accent. */
  color = input<string>();
  disabled = input(false, { transform: booleanAttribute });
  wide = input(false, { transform: booleanAttribute });
  compact = input(false, { transform: booleanAttribute });
}

import { booleanAttribute, Component, computed, input } from '@angular/core';
import { Icon } from '../../icon';

export type ChipVariant = 'outline' | 'soft' | 'solid';
export type ChipSize = 'sm' | 'md' | 'lg';

const ICON_SIZES: Record<ChipSize, number> = { sm: 12, md: 16, lg: 20 };

/**
 * A pill: a label, a count, a status or a small button. Anything put inside it sits in a row after the optional
 * emoji or icon; style your own spans inside (e.g. a lighter second part).
 *
 *   variant  outline: the surface color with a border (the default; header pills, labels)
 *            soft: a tint of `tone` with text in it (tags, "New", highlights)
 *            solid: filled with `tone`, white text (counts, main actions)
 *   size     sm: a badge (counts, "New")   md: the default   lg: for the header bar
 *   tone     any CSS color; defaults to the theme's accent. Also settable as the --chip-tone CSS variable.
 *   selected shown as chosen (a soft accent fill), e.g. the current option in a row of chip buttons
 *
 * Plain:        <hl-chip size="lg" emoji="🎃">Halloween</hl-chip>
 * A count:      <hl-chip size="sm" variant="solid" [tone]="list.color">{{ count }}</hl-chip>
 * A button:     <button hl-chip type="button" variant="solid" icon="plus" (click)="…">Add event</button>
 * A link:       <a hl-chip routerLink="/lists" trailingIcon="chevron-right">See all</a>
 * As a button or link it keeps the element's own behavior (focus, keyboard, disabled), with hover and focus styles.
 */
@Component({
  selector: 'hl-chip, button[hl-chip], a[hl-chip]',
  imports: [Icon],
  templateUrl: './chip.html',
  styleUrl: './chip.scss',
  host: {
    '[attr.data-variant]': 'variant()',
    '[attr.data-size]': 'size()',
    '[class.selected]': 'selected()',
    '[style.--chip-tone]': 'tone()',
  },
})
export class Chip {
  readonly variant = input<ChipVariant>('outline');
  readonly size = input<ChipSize>('md');
  readonly tone = input<string | null>(null);
  readonly selected = input(false, { transform: booleanAttribute });
  /** Shown first; takes the place of `icon`. */
  readonly emoji = input<string | null>(null);
  /** An icon name from the icon service, shown first. */
  readonly icon = input<string | null>(null);
  /** An icon name shown last, e.g. chevron-right on a link. */
  readonly trailingIcon = input<string | null>(null);

  protected readonly iconSize = computed(() => ICON_SIZES[this.size()]);
}

import { Component, ElementRef, input, model, signal, viewChild } from '@angular/core';
import { Icon } from '../../../../icon';

// TODO: swap for icon names that exist in your icon service.
export const DEFAULT_PROFILE_ICONS = [
  'user', 'star', 'heart', 'smile', 'paw', 'rocket', 'music', 'book', 'gamepad',
  'coffee', 'leaf', 'sun', 'moon', 'bolt', 'flower', 'car', 'bike', 'camera',
  'home', 'briefcase', 'graduation-cap', 'ball',
];

@Component({
  selector: 'hl-icon-carousel',
  imports: [Icon],
  templateUrl: './icon-carousel.html',
  styleUrl: './icon-carousel.scss',
})
export class IconCarouselComponent {
  /** Two-way: the chosen icon name, or null for "show the name's first letter". */
  readonly selected = model<string | null>(null);
  readonly icons = input<string[]>(DEFAULT_PROFILE_ICONS);
  /** Letter shown on the first tile (the "no icon" option). */
  readonly letter = input('');

  private readonly scroller = viewChild.required<ElementRef<HTMLElement>>('scroller');
  protected readonly canPrev = signal(false);
  protected readonly canNext = signal(true);

  protected choose(icon: string | null, tile: HTMLElement) {
    this.selected.set(icon);
    tile.scrollIntoView({ inline: 'center', block: 'nearest', behavior: this.behavior() });
  }

  protected page(direction: -1 | 1) {
    const el = this.scroller().nativeElement;
    el.scrollBy({ left: direction * el.clientWidth * 0.8, behavior: this.behavior() });
  }

  protected updateArrows() {
    const el = this.scroller().nativeElement;
    this.canPrev.set(el.scrollLeft > 1);
    this.canNext.set(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  }

  private behavior(): ScrollBehavior {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  }
}
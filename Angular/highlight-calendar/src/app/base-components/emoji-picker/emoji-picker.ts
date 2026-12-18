import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  model,
  signal,
  viewChild,
} from '@angular/core';
import { EmojiCategory, EmojiEntry, loadEmojiCategories } from './emoji-data';

/** The quick picks passed in, shown as the first category. */
const SUGGESTED_ID = 'suggested';
/** Anything that draws as an emoji, so a pasted or typed emoji that isn't in the list can still be used. */
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
const PANEL_WIDTH = 352;
const PANEL_HEIGHT = 420;
const EDGE = 8;

interface PanelPosition {
  left: number;
  width: number;
  height: number;
  top: number | null;
  bottom: number | null;
}

/**
 * A button showing the chosen emoji that opens a panel of every standard emoji: searchable by name, grouped into
 * categories with tabs that jump to each one, and with the quick picks first as "Suggested". The panel floats above
 * everything (it is a popover), so a scrolling dialog doesn't clip it.
 *   <hl-emoji-picker inputId="task-emoji" [options]="['🛏️', '🪥']" [(value)]="emoji" />
 */
@Component({
  selector: 'hl-emoji-picker',
  templateUrl: './emoji-picker.html',
  styleUrl: './emoji-picker.scss',
  host: {
    '(document:click)': 'onDocumentClick($event)',
  },
})
export class EmojiPicker {
  readonly value = model('');
  /** The quick picks, shown first as "Suggested". */
  readonly options = input<readonly string[]>([]);
  /** For a <label for> outside; goes on the button. */
  readonly inputId = input<string | null>(null);
  /** Shown on the button while no emoji is chosen. */
  readonly placeholder = input('Optional');

  protected readonly isOpen = signal(false);
  protected readonly query = signal('');
  protected readonly position = signal<PanelPosition | null>(null);
  protected readonly activeCategory = signal<string>(SUGGESTED_ID);
  /** The emoji under the pointer or keyboard focus, named in the footer. */
  protected readonly preview = signal<EmojiEntry | null>(null);
  /** Null until the emoji data has loaded. */
  private readonly loaded = signal<EmojiCategory[] | null>(null);

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly trigger = viewChild.required<ElementRef<HTMLButtonElement>>('trigger');
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly searchBox = viewChild<ElementRef<HTMLInputElement>>('search');
  private readonly reposition = () => this.place();
  private readonly onOutsideScroll = (e: Event) => {
    if (!this.panel().nativeElement.contains(e.target as Node)) this.place();
  };

  /** emoji → its entry, to name the quick picks. */
  private readonly lookup = computed(() => {
    const map = new Map<string, EmojiEntry>();
    for (const c of this.loaded() ?? []) for (const e of c.emoji) map.set(e.emoji, e);
    return map;
  });

  protected readonly loading = computed(() => this.loaded() === null);

  /** Suggested (when there are quick picks), then every standard category. */
  protected readonly categories = computed<EmojiCategory[]>(() => {
    const all = this.loaded() ?? [];
    const picks = this.options();
    if (!picks.length) return all;
    const lookup = this.lookup();
    const suggested: EmojiCategory = {
      id: SUGGESTED_ID,
      label: 'Suggested',
      icon: '✨',
      emoji: picks.map((emoji) => lookup.get(emoji) ?? { emoji, label: '', search: '' }),
    };
    return [suggested, ...all];
  });

  /** Every emoji matching all the words searched for, each once. */
  protected readonly results = computed<EmojiEntry[]>(() => {
    const q = this.query().trim().toLowerCase();
    if (!q) return [];
    const words = q.split(/\s+/);
    const seen = new Set<string>();
    const found: EmojiEntry[] = [];
    // A pasted emoji that isn't in the list can still be picked
    if (PICTOGRAPHIC.test(q) && !this.lookup().has(this.query().trim())) {
      const emoji = this.query().trim();
      seen.add(emoji);
      found.push({ emoji, label: 'Use this emoji', search: '' });
    }
    for (const c of this.categories()) {
      for (const e of c.emoji) {
        if (seen.has(e.emoji)) continue;
        if (e.emoji === q || words.every((w) => e.search.includes(w))) {
          seen.add(e.emoji);
          found.push(e);
        }
      }
    }
    return found;
  });

  /** What the footer names: the emoji being pointed at, or else the chosen one. */
  protected readonly footer = computed<EmojiEntry | null>(() => {
    const hovered = this.preview();
    if (hovered) return hovered;
    const v = this.value();
    return v ? (this.lookup().get(v) ?? { emoji: v, label: '', search: '' }) : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopTracking());
  }

  /** Starts fetching the emoji data early, e.g. when the button is hovered, so the panel opens full. */
  protected preload() {
    if (this.loaded() !== null) return;
    void loadEmojiCategories().then((c) => {
      this.loaded.set(c);
      if (this.isOpen()) afterNextRender(() => this.scrollToSelected(), { injector: this.injector });
    });
  }

  protected toggle() {
    if (this.isOpen()) this.close();
    else this.open();
  }

  protected open() {
    if (this.isOpen()) return;
    this.preload();
    this.place();
    this.isOpen.set(true);
    this.panel().nativeElement.showPopover?.();
    window.addEventListener('resize', this.reposition);
    document.addEventListener('scroll', this.onOutsideScroll, true);
    afterNextRender(
      () => {
        this.searchBox()?.nativeElement.focus({ preventScroll: true });
        this.scrollToSelected();
      },
      { injector: this.injector },
    );
  }

  protected close(refocus = false) {
    if (!this.isOpen()) return;
    this.isOpen.set(false);
    this.query.set('');
    this.preview.set(null);
    const panel = this.panel().nativeElement;
    if (panel.matches?.(':popover-open')) panel.hidePopover();
    this.stopTracking();
    if (refocus) this.trigger().nativeElement.focus();
  }

  protected pick(emoji: string) {
    this.value.set(emoji);
    this.close(true);
  }

  protected clear() {
    this.value.set('');
    this.close(true);
  }

  protected setQuery(q: string) {
    this.query.set(q);
    const scroller = this.scroller()?.nativeElement;
    if (scroller) scroller.scrollTop = 0;
  }

  protected jumpTo(id: string) {
    this.activeCategory.set(id);
    const scroller = this.scroller()?.nativeElement;
    const section = scroller?.querySelector<HTMLElement>(`[data-category="${id}"]`);
    if (scroller && section) scroller.scrollTop = section.offsetTop;
  }

  /** Lights the tab of the category being scrolled through. */
  protected onScroll() {
    const scroller = this.scroller()?.nativeElement;
    if (!scroller || this.query()) return;
    let current = this.activeCategory();
    for (const section of scroller.querySelectorAll<HTMLElement>('[data-category]')) {
      if (section.offsetTop <= scroller.scrollTop + 24) current = section.dataset['category'] ?? current;
    }
    this.activeCategory.set(current);
  }

  protected onTriggerKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.open();
    }
  }

  protected onPanelKeydown(e: KeyboardEvent) {
    if (e.key !== 'Escape') return;
    // Stop here, so a dialog around the picker doesn't close too
    e.preventDefault();
    e.stopPropagation();
    this.close(true);
  }

  protected onSearchKeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.tiles()[0]?.focus();
    } else if (e.key === 'Enter') {
      // Enter picks the first match, so "pizza" then Enter is enough
      e.preventDefault();
      const first = this.query().trim() ? this.results()[0] : undefined;
      if (first) this.pick(first.emoji);
    }
  }

  /** Arrow keys move between emoji by where they sit on screen, across category boundaries. */
  protected onGridKeydown(e: KeyboardEvent) {
    const tiles = this.tiles();
    const current = e.target as HTMLElement;
    const i = tiles.indexOf(current);
    if (i < 0) return;
    let next: HTMLElement | undefined;
    switch (e.key) {
      case 'ArrowRight':
        next = tiles[i + 1];
        break;
      case 'ArrowLeft':
        next = i === 0 ? this.searchBox()?.nativeElement : tiles[i - 1];
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        const down = e.key === 'ArrowDown';
        next = this.tileInNextRow(tiles, current, down);
        if (!next && !down) next = this.searchBox()?.nativeElement;
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
    next?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Names the emoji under the pointer or focus in the footer. */
  protected onTileHover(e: Event) {
    const tile = (e.target as HTMLElement).closest<HTMLElement>('[data-emoji]');
    if (!tile) return;
    this.preview.set({ emoji: tile.dataset['emoji'] ?? '', label: tile.dataset['label'] ?? '', search: '' });
  }

  protected onDocumentClick(e: MouseEvent) {
    if (this.isOpen() && !this.host.nativeElement.contains(e.target as Node)) this.close();
  }

  /** Puts the panel under the button, or over it when there is more room above, kept inside the window. */
  private place() {
    const r = this.trigger().nativeElement.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const width = Math.min(PANEL_WIDTH, vw - 2 * EDGE);
    const left = Math.max(EDGE, Math.min(r.left, vw - width - EDGE));
    const below = vh - r.bottom - 4 - EDGE;
    const above = r.top - 4 - EDGE;
    const useBelow = below >= PANEL_HEIGHT || below >= above;
    const height = Math.max(200, Math.min(PANEL_HEIGHT, useBelow ? below : above));
    this.position.set(
      useBelow
        ? { left, width, height, top: r.bottom + 4, bottom: null }
        : { left, width, height, top: null, bottom: vh - r.top + 4 },
    );
  }

  private scrollToSelected() {
    const scroller = this.scroller()?.nativeElement;
    const v = this.value();
    if (!scroller || !v) return;
    // The first copy is in Suggested when it is a quick pick, otherwise in its own category
    const tile = [...scroller.querySelectorAll<HTMLElement>('.tile--selected')][0];
    if (!tile) return;
    scroller.scrollTop = Math.max(0, tile.offsetTop - scroller.clientHeight / 2);
    this.onScroll();
  }

  private tiles() {
    return [...(this.scroller()?.nativeElement.querySelectorAll<HTMLElement>('.tile') ?? [])];
  }

  /** The tile in the row below (or above) the current one that is closest to it sideways. */
  private tileInNextRow(tiles: HTMLElement[], current: HTMLElement, down: boolean): HTMLElement | undefined {
    const from = current.getBoundingClientRect();
    const x = from.left + from.width / 2;
    const ahead = tiles.filter((t) => {
      const top = t.getBoundingClientRect().top;
      return down ? top > from.top + 4 : top < from.top - 4;
    });
    if (!ahead.length) return undefined;
    const rowTop = ahead.reduce(
      (best, t) => {
        const top = t.getBoundingClientRect().top;
        return down ? Math.min(best, top) : Math.max(best, top);
      },
      down ? Infinity : -Infinity,
    );
    const row = ahead.filter((t) => Math.abs(t.getBoundingClientRect().top - rowTop) < 4);
    return row.reduce((best, t) => {
      const d = (el: HTMLElement) =>
        Math.abs(el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2 - x);
      return d(t) < d(best) ? t : best;
    });
  }

  private stopTracking() {
    window.removeEventListener('resize', this.reposition);
    document.removeEventListener('scroll', this.onOutsideScroll, true);
  }
}

import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  booleanAttribute,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  Injector,
  input,
  model,
  Renderer2,
  signal,
  TemplateRef,
  untracked,
  viewChild,
} from '@angular/core';

export interface DropDownOption {
  value: string;
  label: string;
  icon?: string; // emoji or short text, as before
  disabled?: boolean;
  /** Extra words the search also matches, such as another name for the same thing. */
  keywords?: string;
}

/** What a custom row template (see optionTemplate) gets: the option, and whether it is selected. */
export interface DropDownOptionContext {
  $implicit: DropDownOption;
  selected: boolean;
}

/** Lower-cases and turns "America/New_York" style separators into spaces so searches match across them. */
function normalizeForSearch(text: string): string {
  return text.toLowerCase().replace(/[_/-]+/g, ' ');
}

let nextDropDownId = 0;
/** The list's usual height (drop-down.scss), and the least it's shortened to when there's no room for it. */
const LIST_MAX_HEIGHT = 220;
const LIST_MIN_HEIGHT = 72;

@Component({
  imports: [NgTemplateOutlet],
  selector: 'hl-drop-down',
  styleUrl: './drop-down.scss',
  templateUrl: './drop-down.html',
  host: {
    '[class.hl-disabled]': 'disabled()',
    '(document:click)': 'onDocumentClick($event)',
  },
})
export class DropDown {
  options = input<DropDownOption[]>([]);
  placeholder = input('Select…');
  multiple = input(false, { transform: booleanAttribute });
  disabled = input(false, { transform: booleanAttribute });
  hover = input(false, { transform: booleanAttribute });
  /** Keeps the trigger as wide as the longest option, so it doesn't resize when the selection changes. */
  fitLargest = input(false, { transform: booleanAttribute });
  /** The trigger always shows this text, whatever is selected, e.g. "Filter". */
  fixedLabel = input<string | null>(null);
  /** The trigger's accessible name, for a drop-down with no visible label of its own. */
  ariaLabel = input<string | null>(null);
  /**
   * Draws each row from this template instead of the icon and label, e.g. a name with a switch:
   * `<ng-template #row let-opt let-selected="selected">…</ng-template>`. Clicking anywhere on a row still
   * selects it, so anything interactive in the template should be `inert`.
   */
  optionTemplate = input<TemplateRef<DropDownOptionContext> | null>(null);
  /** Minimum width of the open list in px, for when the trigger is narrower than the rows need. */
  panelMinWidth = input<number | null>(null);
  /** Shows a search box above the options that filters them as you type. */
  searchable = input(false, { transform: booleanAttribute });
  searchPlaceholder = input('Search…');
  /**
   * The parent supplies the options for what is typed (see [(query)]) instead of the list filtering itself,
   * e.g. a city lookup. Needs searchable. The chosen option keeps its label as the options change.
   */
  remote = input(false, { transform: booleanAttribute });
  /** Shows "Searching…" instead of the empty text while a remote lookup is running. */
  loading = input(false, { transform: booleanAttribute });
  emptyText = input('No matches');
  value = model<string | string[] | null>(null);
  /** What is typed in the search box; resets to '' when the list closes. */
  query = model('');

  protected isOpen = signal(false);
  protected dropUp = signal(false);
  /** A shorter list than its usual LIST_MAX_HEIGHT, when there isn't room for that either way; null for usual. */
  protected listMaxHeight = signal<number | null>(null);
  protected listId = `hl-drop-down-list-${nextDropDownId++}`;

  private renderer = inject(Renderer2);
  private injector = inject(Injector);
  private destroyRef = inject(DestroyRef);
  private listEl = viewChild.required<ElementRef<HTMLElement>>('list');
  private searchEl = viewChild<ElementRef<HTMLInputElement>>('search');

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private triggerEl = viewChild.required<ElementRef<HTMLElement>>('trigger');
  private dropdownEl = viewChild.required<ElementRef<HTMLElement>>('dropdown');
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

  /** The options matching the search words (every word must appear), or all of them when not searching. */
  protected visibleOptions = computed(() => {
    const words = normalizeForSearch(this.query()).split(' ').filter(Boolean);
    if (!this.searchable() || this.remote() || words.length === 0) return this.options();
    return this.options().filter((o) => {
      const text = normalizeForSearch(`${o.label} ${o.value} ${o.keywords ?? ''}`);
      return words.every((w) => text.includes(w));
    });
  });

  // Selected values, ignoring any that no longer exist in options
  protected selected = computed(() => {
    const v = this.value();
    const chosen = v == null ? [] : Array.isArray(v) ? v : [v];
    if (this.remote()) return chosen; // the choice may not be among the options shown right now
    const valid = new Set(this.options().map((o) => o.value));
    return chosen.filter((x) => valid.has(x));
  });

  // Remote options change as you type, so remember the ones seen to keep the chosen option's label
  private seen = signal(new Map<string, DropDownOption>());

  protected selectedOptions = computed(() => {
    const lookup = this.remote() ? new Map(this.seen()) : new Map<string, DropDownOption>();
    for (const o of this.options()) lookup.set(o.value, o);
    return this.selected()
      .map((v) => lookup.get(v))
      .filter((o): o is DropDownOption => !!o);
  });

  protected label = computed(() => {
    const names = this.selectedOptions().map((o) => o.label);
    if (names.length === 0) return null;
    if (!this.multiple() || names.length <= 2) return names.join(', ');
    return `${names[0]}, ${names[1]} +${names.length - 2} more`;
  });

  protected triggerIcon = computed(() => (this.multiple() ? undefined : this.selectedOptions()[0]?.icon));

  constructor() {
    effect(() => {
      const options = this.options();
      if (!this.remote()) return;
      untracked(() => {
        const chosen = new Set(this.selected());
        const next = new Map([...this.seen()].filter(([value]) => chosen.has(value)));
        for (const o of options) next.set(o.value, o);
        this.seen.set(next);
      });
    });
    afterNextRender(() => {
      const off = this.renderer.listen(this.listEl().nativeElement, 'click', (e: MouseEvent) => {
        const li = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
        const index = li?.dataset['index'];
        const opt = index === undefined ? undefined : this.visibleOptions()[Number(index)];
        if (opt) this.select(opt);
      });
      this.destroyRef.onDestroy(off);
    });
  }

  protected isSelected(v: string) {
    return this.selected().includes(v);
  }

  protected select(opt: DropDownOption) {
    if (opt.disabled) return;
    if (this.multiple()) {
      const cur = this.selected();
      this.value.set(cur.includes(opt.value) ? cur.filter((v) => v !== opt.value) : [...cur, opt.value]);
    } else {
      this.value.set(opt.value);
      this.close();
    }
  }

  clear() {
    this.value.set(this.multiple() ? [] : null);
  }

  /** The part of the window `el` can be seen in: cut down by every ancestor that clips what overflows it. */
  private visibleArea(el: HTMLElement): { top: number; bottom: number } {
    let top = 0;
    let bottom = window.innerHeight;
    for (let node = el.parentElement; node; node = node.parentElement) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === 'visible') continue;
      const rect = node.getBoundingClientRect();
      top = Math.max(top, rect.top);
      bottom = Math.min(bottom, rect.bottom);
    }
    return { top, bottom };
  }

  protected open() {
    if (this.isOpen() || this.disabled()) return;
    const trigger = this.triggerEl().nativeElement;
    const triggerRect = trigger.getBoundingClientRect();
    const dropHeight = this.dropdownEl().nativeElement.offsetHeight;
    // The room it can open into: the window's, or less inside something that scrolls and would cut the list off
    // (a wizard's step, with its buttons below it)
    const room = this.visibleArea(trigger);
    const below = room.bottom - triggerRect.bottom - 8;
    const above = triggerRect.top - room.top - 8;
    // Down when it fits, else up when that fits; when neither does, toward the bigger room, with a shorter list
    const up = below < dropHeight && (above >= dropHeight || above > below);
    this.dropUp.set(up);
    const space = up ? above : below;
    this.listMaxHeight.set(
      space >= dropHeight ? null : Math.max(LIST_MIN_HEIGHT, LIST_MAX_HEIGHT - (dropHeight - space)),
    );
    this.isOpen.set(true);
    if (this.searchable()) {
      // Wait for the panel to render, then jump to the search box and show the current choice
      afterNextRender(
        () => {
          this.searchEl()?.nativeElement.focus({ preventScroll: true });
          this.scrollToSelected();
        },
        { injector: this.injector },
      );
    }
  }
  protected close() {
    this.isOpen.set(false);
    this.query.set('');
  }
  protected toggle() {
    if (this.isOpen()) {
      this.close();
    } else {
      this.open();
    }
  }

  protected onDocumentClick(e: MouseEvent) {
    if (!this.host.nativeElement.contains(e.target as Node)) this.close();
  }

  protected onMouseEnter() {
    if (!this.hover() || this.isTouch) return;
    clearTimeout(this.hoverTimer);
    this.open();
  }
  protected onMouseLeave() {
    if (!this.hover() || this.isTouch) return;
    this.hoverTimer = setTimeout(() => this.close(), 200);
  }

  protected onTriggerKeydown(e: KeyboardEvent) {
    switch (e.key) {
      case 'Enter':
      case ' ':
        e.preventDefault();
        this.toggle();
        break;
      case 'Escape':
        this.close();
        break;
      case 'ArrowDown':
        e.preventDefault();
        this.open();
        if (!this.searchable()) this.optionEls()[0]?.focus();
        break;
    }
  }

  protected onSearchKeydown(e: KeyboardEvent) {
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.optionEls()[0]?.focus();
        break;
      case 'Enter': {
        // Enter picks the first match, so typing "tokyo" then Enter is enough
        e.preventDefault();
        const first = this.visibleOptions().find((o) => !o.disabled);
        if (first) this.select(first);
        break;
      }
      case 'Escape':
        this.close();
        this.triggerEl().nativeElement.focus();
        break;
    }
  }

  protected onListKeydown(e: KeyboardEvent) {
    const items = this.optionEls();
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? items.indexOf(active) : -1;
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        items[Math.min(idx + 1, items.length - 1)]?.focus();
        break;
      case 'ArrowUp':
        e.preventDefault();
        if (idx <= 0) (this.searchEl() ?? this.triggerEl()).nativeElement.focus();
        else items[idx - 1].focus();
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        active?.click();
        break;
      case 'Escape':
        this.close();
        this.triggerEl().nativeElement.focus();
        break;
    }
  }

  private scrollToSelected() {
    const list = this.listEl().nativeElement;
    const selected = list.querySelector<HTMLElement>('.hl-drop-down__option--selected');
    if (!selected) return;
    const top = selected.offsetTop - list.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
    list.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
  }

  private optionEls() {
    return [
      ...this.dropdownEl().nativeElement.querySelectorAll<HTMLElement>(
        '.hl-drop-down__option:not(.hl-drop-down__option--disabled)',
      ),
    ];
  }
}

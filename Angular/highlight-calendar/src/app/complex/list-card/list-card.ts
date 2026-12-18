import {
  afterRenderEffect,
  booleanAttribute,
  Component,
  computed,
  ElementRef,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { Chip } from '../../base-components/chip/chip';
import { Icon } from '../../icon';
import { ItemList, ListItem } from '../../models';

/**
 * One list on the lists screen, tinted in its color: the name and how many items are still open at the top, with a
 * delete button; then an add box, the open items and, under them, the completed ones. Tapping an item ticks it off;
 * tapping a completed one puts it back.
 *   <hl-list-card [list]="list" (addItem)="…" (toggleItem)="…" (delete)="…" />
 * `compact` is the smaller card for a panel on Home: no delete button, no completed items, no room kept for a
 * floating button.
 */
@Component({
  selector: 'hl-list-card',
  imports: [Chip, Icon],
  templateUrl: './list-card.html',
  styleUrl: './list-card.scss',
  host: { '[style.--tone]': 'list().color', '[class.compact]': 'compact()' },
})
export class ListCard {
  readonly list = input.required<ItemList>();
  /** The smaller card for Home: just the add box and the open items. */
  readonly compact = input(false, { transform: booleanAttribute });
  /** Enter was pressed in the add box with this text (trimmed, never empty). The box is cleared for the next one. */
  readonly addItem = output<string>();
  /** An item was tapped: tick it off, or put a completed one back. */
  readonly toggleItem = output<ListItem>();
  /** The delete button was pressed (for Groceries and To-Dos it means clear). */
  readonly delete = output<void>();

  protected readonly open = computed(() => this.list().items.filter((i) => !i.done));
  protected readonly done = computed(() => this.list().items.filter((i) => i.done));
  protected readonly doneOpen = signal(true);

  /** The add button has turned into a text box. */
  protected readonly adding = signal(false);
  private readonly addInput = viewChild<ElementRef<HTMLInputElement>>('addInput');

  constructor() {
    afterRenderEffect(() => {
      if (this.adding()) this.addInput()?.nativeElement.focus();
    });
  }

  protected onAddKey(event: KeyboardEvent, box: HTMLInputElement) {
    if (event.key === 'Escape') {
      event.preventDefault();
      box.value = '';
      this.adding.set(false);
    }
  }

  protected submit(event: Event, box: HTMLInputElement) {
    event.preventDefault();
    const text = box.value.trim();
    if (!text) return;
    this.addItem.emit(text);
    // Stays open, so a whole shopping list can be typed in one go
    box.value = '';
  }

  /** Leaving the box closes it once it is empty; typed text is kept for when they come back. */
  protected onAddBlur(box: HTMLInputElement) {
    if (!box.value.trim()) this.adding.set(false);
  }
}

import {
  Component,
  ElementRef,
  inject,
  input,
  model,
  output,
  signal,
  computed,
} from '@angular/core';
import { Icon } from '../../../../icon';

export interface CalendarOption {
  id: string;
  name: string;
  /** e.g. the Google account email, shown as secondary text. */
  account?: string;
  /** Name of the other profile this calendar is linked to, if any. */
  assignedTo?: string;
}

@Component({
  selector: 'hl-calendar-link-select',
  imports: [Icon],
  templateUrl: './calendar-link-select.html',
  styleUrl: './calendar-link-select.scss',
  host: {
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'close()',
  },
})
export class CalendarLinkSelectComponent {
  readonly calendars = input<CalendarOption[]>([]);
  /** The profile color, shown next to calendars that are linked. */
  readonly color = input('#6366f1');
  /** Two-way: ids of the linked calendars. */
  readonly selectedIds = model<string[]>([]);
  /** Two-way: the linked calendars marked primary, ticked first when the profile is chosen for an event. */
  readonly primaryIds = model<string[]>([]);
  /** Fired by the first option; the parent opens the connect calendar wizard. */
  readonly linkCalendar = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly open = signal(false);

  protected readonly summary = computed(() => {
    const names = this.calendars()
      .filter((c) => this.selectedIds().includes(c.id))
      .map((c) => c.name);
    if (!names.length) return 'No calendars linked';
    return names.length <= 2 ? names.join(', ') : `${names.length} calendars linked`;
  });

  protected toggle(id: string) {
    const unlinking = this.selectedIds().includes(id);
    this.selectedIds.update((ids) => (unlinking ? ids.filter((i) => i !== id) : [...ids, id]));
    // A calendar that is no longer linked can't stay primary
    if (unlinking) this.primaryIds.update((ids) => ids.filter((i) => i !== id));
  }

  protected togglePrimary(id: string) {
    this.primaryIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  protected startLink() {
    this.close();
    this.linkCalendar.emit();
  }

  protected close() {
    this.open.set(false);
  }

  protected onDocumentClick(event: Event) {
    if (this.open() && !this.host.nativeElement.contains(event.target as Node)) this.close();
  }
}

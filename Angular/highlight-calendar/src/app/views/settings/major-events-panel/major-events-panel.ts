import { Component, computed, inject, signal } from '@angular/core';
import { DatePicker, DatePickerValue, EmojiPicker, TextInput, Toggle } from '../../../base-components';
import { Icon } from '../../../icon';
import { MajorEvent } from '../../../models';
import { CalendarState, ConfirmService, MajorEventsService, ToastService } from '../../../services';
import { parseISO, toISO } from '../../../utils/date-utils';

const MAX_NAME = 60; // as the server allows
const QUICK_EMOJI = ['⭐', '🎉', '💍', '✈️', '🏖️', '🏰', '🎓', '👶', '🏠', '🎂', '❤️', '🎟️'];
const DAY_MS = 86_400_000;
const MONTH_DAY = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric' });
const FULL_DATE = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' });

/**
 * Settings › Major events: the dates Home counts down to. Holidays come with the calendar and birthdays come from the
 * profiles; both can be removed (and restored). Custom events are added here, once or every year, and deleted.
 */
@Component({
  selector: 'hl-major-events-panel',
  imports: [DatePicker, EmojiPicker, Icon, TextInput, Toggle],
  templateUrl: './major-events-panel.html',
  styleUrl: './major-events-panel.scss',
})
export class MajorEventsPanel {
  private readonly majorEvents = inject(MajorEventsService);
  private readonly calendar = inject(CalendarState);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  protected readonly nameMax = MAX_NAME;
  protected readonly quickEmoji = QUICK_EMOJI;

  protected readonly shown = computed(() => this.majorEvents.events.value().filter((e) => !e.hidden));
  protected readonly removed = computed(() => this.majorEvents.events.value().filter((e) => e.hidden));
  protected readonly loaded = computed(() => this.majorEvents.events.hasValue());

  // The add form
  protected readonly name = signal('');
  protected readonly date = signal<Date | null>(null);
  protected readonly yearly = signal(false);
  protected readonly emoji = signal('');
  protected readonly saving = signal(false);
  protected readonly canAdd = computed(() => !!this.name().trim() && !!this.date() && !this.saving());

  constructor() {
    // Profiles' birthdays may have changed since the list was loaded
    this.majorEvents.events.reload();
  }

  protected onDate(value: DatePickerValue) {
    this.date.set(value instanceof Date ? value : null);
  }

  protected async add(event: Event) {
    event.preventDefault();
    const date = this.date();
    if (!this.canAdd() || !date) return;
    this.saving.set(true);
    try {
      await this.majorEvents.create({
        name: this.name().trim(),
        date: toISO(date),
        yearly: this.yearly(),
        emoji: this.emoji().trim() || undefined,
      });
      this.name.set('');
      this.date.set(null);
      this.yearly.set(false);
      this.emoji.set('');
    } catch (err) {
      this.fail('Could not add the event', err);
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove(event: MajorEvent) {
    // Holidays and birthdays are only hidden, so they can come back; a custom event is gone for good
    if (
      event.kind === 'custom' &&
      !(await this.confirm.ask({
        title: `Delete ${event.name}?`,
        message: 'It will no longer be counted down to on Home.',
        confirmLabel: 'Delete',
        danger: true,
      }))
    ) {
      return;
    }
    try {
      await this.majorEvents.remove(event);
    } catch (err) {
      this.fail('Could not remove the event', err);
    }
  }

  protected async restore(event: MajorEvent) {
    try {
      await this.majorEvents.restore(event);
    } catch (err) {
      this.fail('Could not restore the event', err);
    }
  }

  /** When it falls, in words: the holiday's rule, the birthday, or the custom date. */
  protected when(event: MajorEvent): string {
    if (event.kind === 'holiday') return event.rule ?? '';
    const date = event.date ? parseISO(event.date) : null;
    if (!date) return '';
    if (event.kind === 'birthday') return `Birthday · ${MONTH_DAY.format(date)}`;
    return event.yearly ? `Every year on ${MONTH_DAY.format(date)}` : FULL_DATE.format(date);
  }

  /** "Today", "Tomorrow", "In 14 days", or "Passed" for a one-off that's over. */
  protected countdown(event: MajorEvent): string {
    const next = event.next ? parseISO(event.next) : null;
    if (!next) return 'Passed';
    const days = Math.round((next.getTime() - this.calendar.today().getTime()) / DAY_MS);
    return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days`;
  }

  private fail(title: string, err: unknown) {
    this.toast.show({ title, description: err instanceof Error ? err.message : undefined, kind: 'error' });
  }
}

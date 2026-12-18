import { Component, computed, inject } from '@angular/core';
import { Chip } from '../../base-components/chip/chip';
import { MajorEventsService } from '../../services/major-events.service';
import { parseISO } from '../../utils/date-utils';

const LONG_DATE = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

/**
 * A chip counting down to the next major event (a holiday, a birthday, or one added in Settings), e.g.
 * "🎃 Halloween · 14 days". Shows nothing when there is none to come.
 */
@Component({
  selector: 'hl-major-event-chip',
  imports: [Chip],
  templateUrl: './major-event-chip.html',
  styleUrl: './major-event-chip.scss',
  host: { '[class.major-chip--active]': '!!upcoming()' },
})
export class MajorEventChip {
  private readonly majorEvents = inject(MajorEventsService);

  protected readonly upcoming = this.majorEvents.upcoming;

  protected readonly when = computed(() => {
    const days = this.upcoming()?.days ?? 0;
    return days === 0 ? 'Today!' : days === 1 ? 'Tomorrow' : `${days} days`;
  });

  /** The date in full, and the age a birthday's profile turns, for the tooltip. */
  protected readonly detail = computed(() => {
    const up = this.upcoming();
    const next = up?.event.next ? parseISO(up.event.next) : null;
    if (!up || !next) return '';
    const turning = up.event.turning !== null ? ` · turns ${up.event.turning}` : '';
    return `${LONG_DATE.format(next)}${turning}`;
  });

  constructor() {
    // A birthday or event may have changed in Settings since the list was loaded
    this.majorEvents.events.reload();
  }
}

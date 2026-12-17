import { Component, ElementRef, computed, inject, signal, viewChild } from '@angular/core';
import { Button, Drawer } from '../../base-components';
import { Icon } from '../../icon';
import { CalendarEvent, EventDraft } from '../../models';
import { ApiClient, ApiError, AppSettingsService, EventService, ToastService } from '../../services';
import { isAllDay, parseEventDate, parseISO } from '../../utils/date-utils';
import { findDuplicate } from '../../utils/duplicates';
import { todayIn } from '../../utils/time-utils';
import { EventFormDialog } from '../event-form-dialog/event-form-dialog';

type Stage = 'closed' | 'reading' | 'review';

interface FoundEvent {
  draft: EventDraft;
  added: boolean;
}

/**
 * Turns a photo into calendar events. Call start() (from a tile or button): it asks for a photo (the camera or
 * the photo library), sends it to the AI, and lists the events found in a sheet. Each one opens in the event
 * form, filled in, to be checked and saved: nothing is added without that. An event that looks like one already on
 * the calendar (see findDuplicate) is marked, so it isn't added twice by mistake.
 *   <hl-photo-events #photo />  <hl-tile (click)="photo.start()" ... />
 */
@Component({
  selector: 'hl-photo-events',
  imports: [Button, Drawer, EventFormDialog, Icon],
  templateUrl: './photo-events.html',
  styleUrl: './photo-events.scss',
})
export class PhotoEvents {
  private readonly events = inject(EventService);
  private readonly api = inject(ApiClient);
  private readonly settings = inject(AppSettingsService);
  private readonly toasts = inject(ToastService);
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('file');

  protected readonly stage = signal<Stage>('closed');
  protected readonly found = signal<FoundEvent[]>([]);
  protected readonly addedCount = computed(() => this.found().filter((f) => f.added).length);
  /** The event open in the form. */
  protected readonly editing = signal<FoundEvent | null>(null);
  protected readonly formOpen = signal(false);
  /** The calendar's events over the days the found ones are on, to spot duplicates. */
  private readonly existing = signal<CalendarEvent[]>([]);
  /** For each found event, the existing event it looks like, if any. */
  protected readonly duplicates = computed(() => {
    const existing = this.existing();
    return new Map(this.found().map((f) => [f, f.added ? null : findDuplicate(f.draft, existing)]));
  });

  private request: AbortController | null = null;

  private readonly dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  /** Asks for a photo. Everything else follows from the one picked. */
  start() {
    const input = this.fileInput().nativeElement;
    input.value = ''; // so picking the same photo again still counts as a change
    input.click();
  }

  protected async onPicked(input: HTMLInputElement) {
    const photo = input.files?.[0];
    if (!photo) return;
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.found.set([]);
    this.stage.set('reading');
    try {
      const drafts = await this.events.draftsFromImage(
        photo,
        todayIn(this.settings.effectiveTimeZone()),
        request.signal,
      );
      if (request.signal.aborted) return;
      if (!drafts.length) {
        this.stage.set('closed');
        this.toasts.show({
          title: 'No events found',
          description: 'Try a closer, sharper photo with the date and time in view.',
        });
        return;
      }
      await this.loadExisting(drafts, request.signal);
      if (request.signal.aborted) return;
      this.found.set(drafts.map((draft) => ({ draft, added: false })));
      this.stage.set('review');
      // One event: straight to the form, unless it may already be on the calendar (the warning is in the list)
      const only = this.found()[0];
      if (drafts.length === 1 && !this.duplicates().get(only)) this.review(only);
    } catch (err) {
      if (request.signal.aborted) return;
      this.stage.set('closed');
      // The server can't be reached, or answered 5xx: ApiClient has already shown it
      if (err instanceof ApiError && err.reported) return;
      this.toasts.show({
        title: "Couldn't read the photo",
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  protected review(item: FoundEvent) {
    this.editing.set(item);
    this.formOpen.set(true);
  }

  protected onSaved() {
    const item = this.editing();
    if (!item) return;
    this.found.update((list) => list.map((f) => (f === item ? { ...f, added: true } : f)));
    // What was just added counts too: a photo can show the same event twice
    void this.loadExisting(this.found().map((f) => f.draft));
    // Once everything is added there is nothing left to do here
    if (this.found().every((f) => f.added)) {
      this.toasts.show({ title: this.found().length === 1 ? 'Event added' : 'Events added', kind: 'success' });
      this.stage.set('closed');
    }
  }

  /**
   * Loads the events already on the calendar around the found ones' days (a day either side, for events crossing
   * midnight or time zones). If that fails nothing is marked: the warning is a help, not a gate.
   */
  private async loadExisting(drafts: EventDraft[], signal?: AbortSignal) {
    const days = drafts.flatMap((d) => [d.date, d.end_date ?? d.date]).sort();
    const first = parseISO(days[0]);
    const last = parseISO(days[days.length - 1]);
    if (!first || !last) return;
    const start = new Date(first.getFullYear(), first.getMonth(), first.getDate() - 1).toISOString();
    const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 2).toISOString();
    try {
      const qs = new URLSearchParams({ start, end });
      this.existing.set(await this.api.get<CalendarEvent[]>(`/api/events?${qs}`, { signal }));
    } catch {
      if (!signal?.aborted) this.existing.set([]);
    }
  }

  /** The sheet was closed: stop reading the photo, if it still is. */
  protected onSheetClosed() {
    this.request?.abort();
    this.request = null;
    this.stage.set('closed');
  }

  protected sheetOpen = computed(() => this.stage() !== 'closed');

  protected setSheetOpen(open: boolean) {
    if (!open) this.onSheetClosed();
  }

  protected when(d: EventDraft): string {
    const first = parseISO(d.date);
    const last = d.end_date ? parseISO(d.end_date) : null;
    let text = first ? this.dayFormat.format(first) : d.date;
    if (last) text += ` – ${this.dayFormat.format(last)}`;
    if (!d.start_time) return `${text} · All day`;
    const times = [d.start_time, d.end_time].filter((t): t is string => !!t).map((t) => this.clock(t));
    return `${text} · ${times.join(' – ')}`;
  }

  /** When an event already on the calendar is, e.g. "Sat, Mar 14 · 9:00 AM". */
  protected existingWhen(ev: CalendarEvent): string {
    const start = parseEventDate(ev.start);
    const day = this.dayFormat.format(start);
    if (isAllDay(ev)) return `${day} · All day`;
    return `${day} · ${this.clock(`${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`)}`;
  }

  /** "14:30" in the chosen clock format. */
  private clock(time: string): string {
    if (this.settings.timeFormat() === '24') return time;
    const [h, m] = time.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
}

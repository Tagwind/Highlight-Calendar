import { Component, ElementRef, computed, inject, input, signal, viewChild } from '@angular/core';
import { Button, Chip, Drawer, DrawerSide } from '../../base-components';
import { Icon } from '../../icon';
import { CalendarEvent, EventDraft, PendingEvent } from '../../models';
import {
  AiSettingsService,
  ApiClient,
  ApiError,
  AppSettingsService,
  PendingEventsService,
  ProfileService,
  ToastService,
} from '../../services';
import { isAllDay, parseEventDate, parseISO } from '../../utils/date-utils';
import { findDuplicate } from '../../utils/duplicates';
import { todayIn } from '../../utils/time-utils';
import { EventFormDialog } from '../event-form-dialog/event-form-dialog';

type Stage = 'closed' | 'reading' | 'review';

/**
 * Events found by the AI, and the photo scan that finds them. scan() asks for a photo (the camera or the photo
 * library) and has the AI read it; what it finds is saved by the server as pending events, so nothing is lost if
 * the app closes before they are checked. open() shows everything waiting. Each event opens in the event form,
 * filled in, to be checked and saved: nothing is added without that. Adding one, or dismissing it, takes it off
 * the list. An event that looks like one already on the calendar (see findDuplicate) is marked, so it isn't added
 * twice by mistake.
 *   <hl-photo-events #photo />  <hl-tile (click)="photo.scan()" ... />  <hl-tile (click)="photo.open()" ... />
 * On a large screen, slide it in from the side: <hl-photo-events side="right" />
 */
@Component({
  selector: 'hl-photo-events',
  imports: [Button, Chip, Drawer, EventFormDialog, Icon],
  templateUrl: './photo-events.html',
  styleUrl: './photo-events.scss',
  host: { '[attr.data-side]': 'side()' },
})
export class PhotoEvents {
  /** Where the list slides in from: a sheet from the bottom on a phone, a panel from the side on a large screen. */
  readonly side = input<DrawerSide>('bottom');
  /**
   * How many other things are waiting, listed by what is put inside (the companion's recipes): the sheet then
   * opens with no events waiting, and its heading says To review.
   */
  readonly others = input(0);

  private readonly pending = inject(PendingEventsService);
  private readonly api = inject(ApiClient);
  private readonly settings = inject(AppSettingsService);
  private readonly toasts = inject(ToastService);
  private readonly profiles = inject(ProfileService).profiles.value;
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('file');

  private readonly ai = inject(AiSettingsService);
  protected readonly stage = signal<Stage>('closed');
  /** The AI computer has no graphics card, so reading takes minutes (Settings > AI & email). */
  protected readonly slowAi = signal(false);
  protected readonly sheetOpen = computed(() => this.stage() !== 'closed');
  protected readonly items = this.pending.items;
  /** The batch the last scan found, marked as new in the list. */
  protected readonly newBatch = signal<string | null>(null);
  /** The event open in the form. */
  protected readonly editing = signal<PendingEvent | null>(null);
  protected readonly formOpen = signal(false);
  /** Being dismissed or taken off after adding, so it can't be tapped twice. */
  protected readonly busy = signal<ReadonlySet<number>>(new Set());

  /** The calendar's events over the days the pending ones are on, to spot duplicates. */
  private readonly existing = signal<CalendarEvent[]>([]);
  /** For each pending event (by id), the existing event it looks like, if any. */
  protected readonly duplicates = computed(() => {
    const existing = this.existing();
    return new Map(this.items().map((p) => [p.id, findDuplicate(p, existing)]));
  });

  private request: AbortController | null = null;
  private readonly dayFormat = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

  /** Asks for a photo. Everything else follows from the one picked. */
  scan() {
    const input = this.fileInput().nativeElement;
    input.value = ''; // so picking the same photo again still counts as a change
    input.click();
  }

  /** Shows the events waiting to be checked. */
  async open() {
    this.newBatch.set(null);
    this.stage.set('review');
    await this.pending.load();
    await this.loadExisting();
    if (!this.items().length && !this.others()) this.stage.set('closed');
  }

  protected async onPicked(input: HTMLInputElement) {
    const photo = input.files?.[0];
    if (!photo) return;
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.stage.set('reading');
    this.ai.get().then(
      (s) => this.slowAi.set(s.ai_speed === 'slow'),
      () => undefined, // only for the hint
    );
    try {
      const found = await this.pending.scanPhoto(photo, todayIn(this.settings.effectiveTimeZone()), request.signal);
      if (request.signal.aborted) return;
      if (!found.length) {
        this.stage.set(this.items().length ? 'review' : 'closed');
        this.toasts.show({
          title: 'No events found',
          description: 'Try a closer, sharper photo with the date and time in view.',
        });
        return;
      }
      this.newBatch.set(found[0].batch_id);
      await this.loadExisting();
      if (request.signal.aborted) return;
      this.stage.set('review');
      // One new event: straight to the form, unless it may already be on the calendar (the warning is in the list)
      if (found.length === 1 && !this.duplicates().get(found[0].id)) this.review(found[0]);
    } catch (err) {
      if (request.signal.aborted) return;
      this.stage.set(this.items().length ? 'review' : 'closed');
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

  protected review(item: PendingEvent) {
    this.editing.set(item);
    this.formOpen.set(true);
  }

  /** The event form saved the one being checked: it is on the calendar now, so it stops waiting. */
  protected async onSaved() {
    const item = this.editing();
    if (!item) return;
    this.toasts.show({ title: 'Added to the calendar', kind: 'success' });
    await this.takeOff(item);
    // What was just added counts too: a photo can show the same event twice
    await this.loadExisting();
  }

  protected async dismiss(item: PendingEvent) {
    await this.takeOff(item);
  }

  private async takeOff(item: PendingEvent) {
    this.busy.update((s) => new Set(s).add(item.id));
    try {
      await this.pending.remove(item.id);
    } catch {
      // Stays listed; a server failure is reported by ApiClient. If it was added, it is now marked as a duplicate.
    } finally {
      this.busy.update((s) => {
        const next = new Set(s);
        next.delete(item.id);
        return next;
      });
    }
    if (!this.items().length && !this.others() && this.stage() === 'review') this.stage.set('closed');
  }

  /**
   * Loads the events already on the calendar around the pending ones' days (a day either side, for events crossing
   * midnight or time zones). If that fails nothing is marked: the warning is a help, not a gate.
   */
  private async loadExisting() {
    if (!this.items().length) return;
    const days = this.items()
      .flatMap((d) => [d.date, d.end_date ?? d.date])
      .sort();
    const first = parseISO(days[0]);
    const last = parseISO(days[days.length - 1]);
    if (!first || !last) return;
    const start = new Date(first.getFullYear(), first.getMonth(), first.getDate() - 1).toISOString();
    const end = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 2).toISOString();
    try {
      const qs = new URLSearchParams({ start, end });
      this.existing.set(await this.api.get<CalendarEvent[]>(`/api/events?${qs}`));
    } catch {
      this.existing.set([]);
    }
  }

  /**
   * The sheet was closed. A photo still being read is let go: the server finishes reading it and keeps what it
   * finds, which shows up in the list next time.
   */
  close() {
    this.request?.abort();
    this.request = null;
    this.stage.set('closed');
  }

  protected setSheetOpen(open: boolean) {
    if (!open) this.close();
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

  /** The profiles a pending event is for, for showing their names. */
  protected forProfiles(item: PendingEvent) {
    const byId = new Map(this.profiles().map((p) => [p.id, p]));
    return item.profile_ids.flatMap((id) => byId.get(id) ?? []);
  }

  /** Where an event came from, when it wasn't scanned in the app: Hermes passes on emails and chats. */
  protected from(item: PendingEvent): string | null {
    const who = item.source_detail;
    if (item.source === 'email') return who ? `Emailed by ${who}` : 'From an email';
    if (item.source === 'chat') return who ? `Sent by ${who}` : 'From a chat';
    return null;
  }

  /** When an event already on the calendar is, e.g. "Sat, Mar 14 · 9:00 AM". */
  protected existingWhen(ev: CalendarEvent): string {
    const start = parseEventDate(ev.start);
    const day = this.dayFormat.format(start);
    if (isAllDay(ev)) return `${day} · All day`;
    const hhmm = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    return `${day} · ${this.clock(hhmm)}`;
  }

  /** "14:30" in the chosen clock format. */
  private clock(time: string): string {
    if (this.settings.timeFormat() === '24') return time;
    const [h, m] = time.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
}

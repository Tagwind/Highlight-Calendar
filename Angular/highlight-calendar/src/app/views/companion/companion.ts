import { afterNextRender, Component, computed, DestroyRef, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Tile } from '../../base-components';
import { Agenda } from '../../complex/agenda/agenda';
import { EventFormDialog } from '../../complex/event-form-dialog/event-form-dialog';
import { GiveStarsDialog } from '../../complex/give-stars-dialog/give-stars-dialog';
import { PendingRecipeList } from '../../complex/pending-recipe-list/pending-recipe-list';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { RecipeImport } from '../../complex/recipe-import/recipe-import';
import { Icon } from '../../icon';
import { CalendarEvent, PendingRecipe } from '../../models';
import { AppSettingsService } from '../../services/app-settings.service';
import { CalendarState } from '../../services/calendar-state';
import { FALLBACK_REFRESH_MS } from '../../services/live-updates.service';
import { MealService } from '../../services/meal.service';
import { NotificationService } from '../../services/notification.service';
import { PendingEventsService } from '../../services/pending-events.service';
import { ToastService } from '../../services/toast.service';

/** How often the To review lists are loaded again while the app is open. */

const DATE_LABEL = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

/** The pages inside the companion app that its home goes to. */
type CompanionPage = 'calendar' | 'tasks' | 'rewards' | 'lists' | 'meals' | 'recipes' | 'settings';

/**
 * The companion app: what a phone opens to. The calendar's name, with the bell and Settings beside it; what is waiting
 * to be reviewed, when anything is; what's next on the calendar; then the rest in groups (Calendar, Family, Kitchen),
 * each a row of small buttons that go somewhere or do something. It fits a phone's screen without scrolling.
 *
 * It is also where a page shared from another app lands, when the app is installed on the phone's home screen: the
 * web app manifest's share_target opens /companion?share_title=…&share_text=…&share_url=…, and the recipe import
 * reads it. A notification about something to review opens /companion?review=1 (app.ts), which opens the list.
 */
@Component({
  imports: [Agenda, EventFormDialog, GiveStarsDialog, Icon, PendingRecipeList, PhotoEvents, RecipeImport, Tile],
  selector: 'hl-companion',
  styleUrl: './companion.scss',
  templateUrl: './companion.html',
  // Events can be found while the app is in the background (a scan left running, later an email), and recipes
  // checked on the kiosk meanwhile
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class Companion {
  protected readonly settings = inject(AppSettingsService);
  protected readonly pending = inject(PendingEventsService);
  protected readonly meals = inject(MealService);
  protected readonly notifications = inject(NotificationService);
  protected readonly today = inject(CalendarState).today;
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  /** Each group's color, for its buttons' icons. */
  protected readonly calendarColor = 'var(--accent)';
  protected readonly familyColor = '#8b5cf6';
  protected readonly kitchenColor = '#f97316';

  protected readonly eventFormOpen = signal(false);
  /** The event open in the form (one tapped in Up next), or null when adding one. */
  protected readonly editingEvent = signal<CalendarEvent | null>(null);
  protected readonly starsOpen = signal(false);

  protected readonly dateLabel = computed(() => DATE_LABEL.format(this.today()));

  private readonly recipeImport = viewChild.required(RecipeImport);
  // These two by their names in the template: the tests stand in their own for them
  private readonly reviewSheet = viewChild.required<Pick<PhotoEvents, 'open'>>('photoEvents');
  private readonly agenda = viewChild.required<Pick<Agenda, 'reload'>>('agenda');

  /** Events and recipes waiting to be checked: To review lists both. */
  protected readonly reviewCount = computed(() =>
    this.pending.loaded() ? this.pending.count() + this.meals.pending().length : this.meals.pending().length,
  );

  constructor() {
    void this.pending.load();
    afterNextRender(() => this.readAddress());
    // A recipe or event checked on the kiosk leaves the list here too: at once through live updates (the pending
    // events and meal services listen), and on this timer if the live connection dropped
    const timer = setInterval(() => this.refreshReview(), FALLBACK_REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /**
   * What the address asks for: something shared from another app (see the manifest's share_target), read as a
   * recipe, or the review list opened (from a notification).
   */
  private readAddress() {
    const params = this.router.parseUrl(this.router.url).queryParamMap;
    const shared = { title: params.get('share_title'), text: params.get('share_text'), url: params.get('share_url') };
    const review = params.has('review');
    if (!shared.title && !shared.text && !shared.url && !review) return;
    // Off the address, so reloading or coming back doesn't do it again
    void this.router.navigateByUrl('/companion', { replaceUrl: true });
    if (review) this.reviewSheet().open();
    else this.recipeImport().fromShare(shared);
  }

  protected onVisibility() {
    if (document.visibilityState === 'visible') {
      this.refreshReview();
      this.agenda().reload();
    }
  }

  private refreshReview() {
    void this.pending.load();
    this.meals.refreshPending();
  }

  /**
   * A recipe picked in the To review sheet: the sheet makes way for its form. If it was checked on another screen
   * meanwhile it has left the list (and the form says so); the sheet closes when nothing else is waiting.
   */
  protected async reviewRecipe(
    recipe: PendingRecipe,
    form: Pick<RecipeImport, 'review'>,
    sheet: Pick<PhotoEvents, 'close'>,
  ) {
    const opened = await form.review(recipe);
    if (opened || !this.reviewCount()) sheet.close();
  }

  /** What is waiting, e.g. "2 events and 1 recipe". */
  protected reviewCaption(): string {
    const events = this.pending.loaded() ? this.pending.count() : 0;
    const recipes = this.meals.pending().length;
    const parts = [];
    if (events) parts.push(`${events} event${events === 1 ? '' : 's'}`);
    if (recipes) parts.push(`${recipes} recipe${recipes === 1 ? '' : 's'}`);
    return `${parts.join(' and ')} found for you`;
  }

  protected addEvent() {
    this.editingEvent.set(null);
    this.eventFormOpen.set(true);
  }

  protected editEvent(ev: CalendarEvent) {
    this.editingEvent.set(ev);
    this.eventFormOpen.set(true);
  }

  /** The calendar isn't open here, so a new event says it worked; Up next shows the change either way. */
  protected onEventSaved() {
    if (!this.editingEvent()) this.toast.show({ title: 'Event added', kind: 'success' });
    this.agenda().reload();
  }

  protected go(page: CompanionPage) {
    void this.router.navigate(['/companion', page]);
  }
}

import { afterNextRender, Component, computed, DestroyRef, inject, signal, viewChild } from '@angular/core';
import { Router } from '@angular/router';
import { Tile } from '../../base-components';
import { EventFormDialog } from '../../complex/event-form-dialog/event-form-dialog';
import { GiveStarsDialog } from '../../complex/give-stars-dialog/give-stars-dialog';
import { PendingRecipeList } from '../../complex/pending-recipe-list/pending-recipe-list';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { RecipeImport } from '../../complex/recipe-import/recipe-import';
import { RewardFormDialog } from '../../complex/reward-form-dialog/reward-form-dialog';
import { TaskFormDialog } from '../../complex/task-form-dialog/task-form-dialog';
import { PendingRecipe } from '../../models';
import { AppSettingsService } from '../../services/app-settings.service';
import { MealService } from '../../services/meal.service';
import { PendingEventsService } from '../../services/pending-events.service';
import { ToastService } from '../../services/toast.service';

/** How often the To review lists are loaded again while the app is open. */
const REFRESH_MS = 60_000;

/**
 * The companion app: what a phone opens to. A title over a grid of tiles,
 * each tile going somewhere or doing something.
 *
 * It is also where a page shared from another app lands, when the app is installed on the phone's home screen: the
 * web app manifest's share_target opens /companion?share_title=…&share_text=…&share_url=…, and the recipe import
 * reads it.
 */
@Component({
  imports: [
    EventFormDialog,
    GiveStarsDialog,
    PendingRecipeList,
    PhotoEvents,
    RecipeImport,
    RewardFormDialog,
    TaskFormDialog,
    Tile,
  ],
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
  private readonly router = inject(Router);
  private readonly toast = inject(ToastService);

  protected readonly eventFormOpen = signal(false);
  protected readonly taskFormOpen = signal(false);
  protected readonly rewardFormOpen = signal(false);
  protected readonly starsOpen = signal(false);

  private readonly recipeImport = viewChild.required(RecipeImport);

  /** Events and recipes waiting to be checked: To review lists both. */
  private readonly reviewCount = computed(() => this.pending.count() + this.meals.pending().length);
  /** Both lists have loaded and nothing is waiting in either. */
  protected readonly reviewEmpty = computed(
    () => this.pending.loaded() && this.meals.pendingSettled() && !this.reviewCount(),
  );

  constructor() {
    void this.pending.load();
    afterNextRender(() => this.readShared());
    // A recipe saved or discarded on the kiosk leaves the list here too, without reopening the app
    const timer = setInterval(() => this.refreshReview(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  /** Something shared from another app (see the manifest's share_target), read as a recipe. */
  private readShared() {
    const params = this.router.parseUrl(this.router.url).queryParamMap;
    const shared = { title: params.get('share_title'), text: params.get('share_text'), url: params.get('share_url') };
    if (!shared.title && !shared.text && !shared.url) return;
    // Off the address, so reloading or coming back doesn't read it again
    void this.router.navigateByUrl('/companion', { replaceUrl: true });
    this.recipeImport().fromShare(shared);
  }

  protected onVisibility() {
    if (document.visibilityState === 'visible') this.refreshReview();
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

  protected reviewCaption(): string {
    const count = this.reviewCount();
    if (!this.pending.loaded()) return '';
    return count ? `${count} waiting` : 'Nothing waiting';
  }

  protected recipeCaption(): string {
    const count = this.meals.recipes().length;
    return count ? `${count} recipe${count === 1 ? '' : 's'}` : 'Browse and read';
  }

  /** The calendar isn't open here, so say it worked. */
  protected onEventSaved() {
    this.toast.show({ title: 'Event added', kind: 'success' });
  }

  /** The task screen isn't open here, so say it worked. */
  protected onTaskSaved() {
    this.toast.show({ title: 'Task added', kind: 'success' });
  }

  protected openTasks() {
    void this.router.navigate(['/companion/tasks']);
  }

  protected openRewards() {
    void this.router.navigate(['/companion/rewards']);
  }

  protected openRecipes() {
    void this.router.navigate(['/companion/recipes']);
  }

  protected openSettings() {
    void this.router.navigate(['/companion/settings']);
  }
}

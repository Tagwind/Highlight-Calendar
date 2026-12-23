import { computed, inject, Injectable, Injector, linkedSignal, resource, ResourceRef, signal } from '@angular/core';
import {
  Meal,
  MealInput,
  MealPlanCriteria,
  MealPlanRequest,
  PendingRecipe,
  Recipe,
  RecipeDraft,
  RecipeInput,
  RecipeSettings,
  RecipeSource,
} from '../models';
import { toISO, weekRange } from '../utils/date-utils';
import { shrinkImage } from '../utils/image';
import { ApiClient, ApiError } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { NotificationService } from './notification.service';

/** Sorts meals the way the server lists them: by day, then slot, then when they were added. */
const SLOT_ORDER = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 } as const;
const byPlan = (a: Meal, b: Meal) =>
  a.date.localeCompare(b.date) || SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot] || a.id - b.id;
const byTitle = (a: Recipe, b: Recipe) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id - b.id;

/**
 * What a resource last loaded, kept through a failed reload: a kiosk left on the meals screen refreshes it every
 * minute, and one missed refresh (the server restarting) shouldn't empty it, or throw, as reading a resource in its
 * error state does. Writable, for the changes made here, until the next load brings the server's own copy.
 */
function lastLoaded<T>(res: ResourceRef<T[]>) {
  return linkedSignal<T[] | undefined, T[]>({
    source: () => (res.status() === 'error' ? undefined : res.value()),
    computation: (value, previous) => value ?? previous?.value ?? [],
  });
}

/** What is said when a recipe waiting for review was saved or discarded on another screen first. */
export const CHECKED_ELSEWHERE = {
  title: 'Already checked on another screen',
  description: 'It was saved to the recipe box or discarded there.',
} as const;

/** The server's answer for a recipe no longer waiting for review (saved or discarded elsewhere). */
export const isCheckedElsewhere = (err: unknown) => err instanceof ApiError && err.status === 404;

/**
 * The recipe box and the meal plan. `weekStart` (a Sunday) picks the week of meals loaded; the meals screen moves
 * it. Recipes are read from a web page, copied text or a photo as drafts (fromUrl, fromText, fromPhoto), which
 * the recipe form saves. refresh() loads both again, for what was added on another screen (e.g. from the phone).
 *
 * What is read is put on the review list first (addPending), so it isn't lost when the form is closed before it is
 * saved: it waits there, changes and all, to be finished on any screen (the meals screen's recipe box lists them).
 */
@Injectable({ providedIn: 'root' })
export class MealService {
  private readonly api = inject(ApiClient);
  private readonly injector = inject(Injector);

  /** The Sunday the loaded week starts on. */
  readonly weekStart = signal(weekRange(new Date()).start);

  private readonly mealsRes = resource({
    params: () => this.weekStart(),
    loader: ({ params: start, abortSignal }) => {
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      const qs = new URLSearchParams({ start: toISO(start), end: toISO(end) });
      return this.api.get<Meal[]>(`/api/meals?${qs}`, { signal: abortSignal });
    },
    defaultValue: [],
  });

  private readonly recipesRes = resource({
    loader: ({ abortSignal }) => this.api.get<Recipe[]>('/api/recipes', { signal: abortSignal }),
    defaultValue: [],
  });

  private readonly pendingRes = resource({
    loader: ({ abortSignal }) => this.api.get<PendingRecipe[]>('/api/pending-recipes', { signal: abortSignal }),
    defaultValue: [],
  });

  /** The meals planned for the week starting on weekStart. */
  readonly meals = lastLoaded(this.mealsRes);
  /** Recipes waiting to be checked, the newest first. */
  readonly pending = lastLoaded(this.pendingRes);
  /**
   * Asks the meals screen to open a recipe waiting for review (the review notification's click): that one, or the
   * recipe box when it isn't given or has gone. The meals screen sets this back to null.
   */
  readonly reviewRequest = signal<{ pendingId: number | null } | null>(null);
  /** The review list as the server last gave it, not being loaded again: a recipe not in it isn't waiting. */
  readonly pendingSettled = computed(() => ['resolved', 'local', 'error'].includes(this.pendingRes.status()));
  /** Every recipe, by name. */
  readonly recipes = lastLoaded(this.recipesRes);
  /** A week's meals are being loaded for the first time (not refreshed): the grid can show it's waiting. */
  readonly loadingWeek = computed(() => this.mealsRes.status() === 'loading');

  constructor() {
    // Planned, suggested by Hermes, or a recipe saved or discarded on another screen
    inject(LiveUpdatesService).on(['meals', 'meal_plans', 'pending_recipes'], () => this.refresh());
  }

  /** Loads the meals and recipes again, keeping what is shown until they come. */
  refresh() {
    this.mealsRes.reload();
    this.recipesRes.reload();
    this.pendingRes.reload();
  }

  /** Loads the review list again (the phone's To review tile), for what was checked on another screen. */
  refreshPending() {
    this.pendingRes.reload();
  }

  // --- meals ---

  async addMeal(input: MealInput): Promise<Meal> {
    const meal = await this.api.send<Meal>('POST', '/api/meals', input);
    if (this.inWeek(meal.date)) this.meals.set([...this.meals(), meal].sort(byPlan));
    return meal;
  }

  async updateMeal(id: number, input: Partial<MealInput>): Promise<Meal> {
    const meal = await this.api.send<Meal>('PATCH', `/api/meals/${id}`, input);
    const others = this.meals().filter((m) => m.id !== id);
    this.meals.set((this.inWeek(meal.date) ? [...others, meal] : others).sort(byPlan));
    return meal;
  }

  async removeMeal(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/meals/${id}`);
    this.meals.set(this.meals().filter((m) => m.id !== id));
  }

  // --- Plan with AI ---

  /** The newest request sent to Hermes (null before the first, or until it is looked up). */
  readonly plan = signal<MealPlanRequest | null>(null);
  /** Hermes is working on a request: the meals screen says so. */
  readonly planning = computed(() => this.plan()?.status === 'sent');

  /** Asks Hermes to fill the empty cells of these days and slots. Throws (with the server's reason) when it can't. */
  async planWithAi(criteria: MealPlanCriteria): Promise<MealPlanRequest> {
    const plan = await this.api.send<MealPlanRequest>('POST', '/api/meal-plans', criteria);
    this.plan.set(plan);
    return plan;
  }

  /**
   * Looks the newest request up again. When one that was waiting has ended, the week is loaded again (for its
   * suggestions) and the ended request is given back, once, for the screen to say how it went.
   */
  async checkPlan(): Promise<MealPlanRequest | null> {
    const before = this.plan();
    let latest: MealPlanRequest | null;
    try {
      latest = await this.api.get<MealPlanRequest | null>('/api/meal-plans/latest');
    } catch {
      return null;
    }
    this.plan.set(latest);
    if (before?.status === 'sent' && latest?.id === before.id && latest.status !== 'sent') {
      this.mealsRes.reload();
      return latest;
    }
    return null;
  }

  /** Keeps one suggestion: it becomes a planned meal. */
  keepMeal(id: number): Promise<Meal> {
    return this.updateMeal(id, {});
  }

  /** Keeps every suggestion in the shown week. */
  async keepSuggestions(): Promise<void> {
    await this.api.send('POST', '/api/meals/suggestions/keep', this.weekBounds());
    this.meals.set(this.meals().map((m) => (m.suggested ? { ...m, suggested: false } : m)));
  }

  /** Removes every suggestion in the shown week. */
  async clearSuggestions(): Promise<void> {
    await this.api.send('POST', '/api/meals/suggestions/clear', this.weekBounds());
    this.meals.set(this.meals().filter((m) => !m.suggested));
  }

  private weekBounds() {
    const s = this.weekStart();
    return { start: toISO(s), end: toISO(new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6)) };
  }

  // --- recipes ---

  /** Adds a recipe to the box. With pending_id, it is the recipe waiting for review, which leaves that list. */
  async addRecipe(input: RecipeInput): Promise<Recipe> {
    let recipe: Recipe;
    try {
      recipe = await this.api.send<Recipe>('POST', '/api/recipes', input);
    } catch (err) {
      if (input.pending_id !== undefined && isCheckedElsewhere(err)) this.goneElsewhere(input.pending_id);
      throw err;
    }
    this.recipes.set([...this.recipes(), recipe].sort(byTitle));
    if (input.pending_id !== undefined) {
      this.dropPending(input.pending_id);
      this.pendingChanged();
    }
    return recipe;
  }

  async updateRecipe(id: number, input: Partial<RecipeInput>): Promise<Recipe> {
    const recipe = await this.api.send<Recipe>('PATCH', `/api/recipes/${id}`, input);
    this.recipes.set([...this.recipes().filter((r) => r.id !== id), recipe].sort(byTitle));
    return recipe;
  }

  /** Deletes a recipe, and the meals planned with it (the server takes them off the plan too). */
  async removeRecipe(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/recipes/${id}`);
    this.recipes.set(this.recipes().filter((r) => r.id !== id));
    this.meals.set(this.meals().filter((m) => m.recipe_id !== id));
  }

  // --- waiting for review ---

  /** Puts what was read on the review list, and gives it back with the recipes it may duplicate. */
  async addPending(recipe: RecipeDraft, source: RecipeSource): Promise<PendingRecipe> {
    const pending = await this.api.send<PendingRecipe>('POST', '/api/pending-recipes', { recipe, source });
    this.pending.set([pending, ...this.pending().filter((p) => p.id !== pending.id)]);
    this.pendingChanged();
    return pending;
  }

  /** Keeps the changes made to one before its form was closed. */
  async updatePending(id: number, recipe: RecipeDraft): Promise<PendingRecipe> {
    let pending: PendingRecipe;
    try {
      pending = await this.api.send<PendingRecipe>('PATCH', `/api/pending-recipes/${id}`, { recipe });
    } catch (err) {
      if (isCheckedElsewhere(err)) this.goneElsewhere(id);
      throw err;
    }
    this.pending.set(this.pending().map((p) => (p.id === id ? pending : p)));
    this.pendingChanged();
    return pending;
  }

  /** Discards one. Already gone (checked on another screen) counts as done. */
  async discardPending(id: number): Promise<void> {
    try {
      await this.api.send('DELETE', `/api/pending-recipes/${id}`);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    this.dropPending(id);
    this.pendingChanged();
  }

  /**
   * The server's copy of one waiting for review, asked for now: the list here can be a minute old, and one
   * checked on another screen meanwhile shouldn't open in a form that can't save it. null when it isn't waiting
   * any more (the list and the notification center are brought up to date). If the server can't be reached,
   * the copy here.
   */
  async latestPending(id: number): Promise<PendingRecipe | null> {
    let list: PendingRecipe[];
    try {
      list = await this.api.get<PendingRecipe[]>('/api/pending-recipes');
    } catch {
      return this.pending().find((p) => p.id === id) ?? null;
    }
    this.pending.set(list);
    const found = list.find((p) => p.id === id) ?? null;
    if (!found) this.pendingChanged();
    return found;
  }

  /** It was checked on another screen: off the list here, and the notification center catches up. */
  private goneElsewhere(id: number) {
    this.dropPending(id);
    this.pendingChanged();
  }

  private dropPending(id: number) {
    this.pending.set(this.pending().filter((p) => p.id !== id));
  }

  /**
   * The server has updated the "recipes to review" notification to match the list (or taken it away): load the
   * notification center again now, rather than at its next refresh. Asked for here, not injected up front, so the
   * service still works where there is no notification center.
   */
  private pendingChanged() {
    void this.injector.get(NotificationService).refresh();
  }

  /** Reads the recipe on a web page. Nothing is saved: the draft goes to the recipe form. */
  async fromUrl(url: string, signal?: AbortSignal): Promise<RecipeDraft> {
    const { recipe } = await this.api.send<{ recipe: RecipeDraft }>(
      'POST',
      '/api/recipes/from-url',
      { url },
      { signal },
    );
    return recipe;
  }

  /**
   * Has the AI read the recipe in text copied from a page (one the server couldn't open, or anything else). `url`
   * is the page it came from, kept as the recipe's source.
   */
  async fromText(text: string, url: string | null, signal?: AbortSignal): Promise<RecipeDraft> {
    const { recipe } = await this.api.send<{ recipe: RecipeDraft }>(
      'POST',
      '/api/recipes/from-text',
      { text, url },
      { signal },
    );
    return recipe;
  }

  /** Keeps a photo added to a recipe in its form; answers the picture's id, which the recipe is saved with. */
  async addRecipePhoto(photo: Blob): Promise<number> {
    const image = await shrinkImage(photo, 1600);
    const { image_id } = await this.api.send<{ image_id: number }>('POST', '/api/recipe-images', { image });
    return image_id;
  }

  // --- settings ---

  getRecipeSettings(): Promise<RecipeSettings> {
    return this.api.get<RecipeSettings>('/api/settings/recipes');
  }

  /** Whether recipe pictures are kept in the database. Switching it on fetches the ones already missing. */
  setKeepPictures(on: boolean): Promise<RecipeSettings> {
    return this.api.send<RecipeSettings>('PATCH', '/api/settings/recipes', { keep_pictures: on });
  }

  /** Has the AI read the recipe in a photo. Can take ~30s more when the model has to load first. */
  async fromPhoto(photo: Blob, signal?: AbortSignal): Promise<RecipeDraft> {
    // Recipes have small print: a little bigger than an event flyer needs
    const image = await shrinkImage(photo, 1600);
    const { recipe } = await this.api.send<{ recipe: RecipeDraft }>(
      'POST',
      '/api/recipes/from-image',
      { image },
      { signal },
    );
    return recipe;
  }

  private inWeek(date: string): boolean {
    const start = toISO(this.weekStart());
    const s = this.weekStart();
    const end = toISO(new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6));
    return date >= start && date <= end;
  }
}

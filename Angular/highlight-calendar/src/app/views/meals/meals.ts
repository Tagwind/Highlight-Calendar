import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import { Drawer, FabAction, FloatingActionButton } from '../../base-components';
import { isPhoneSized } from '../../device';
import { MealFormDialog } from '../../complex/meal-form-dialog/meal-form-dialog';
import { MealPlanAiDialog } from '../../complex/meal-plan-ai-dialog/meal-plan-ai-dialog';
import { formatMinutes, RecipeDetailDialog } from '../../complex/recipe-detail-dialog/recipe-detail-dialog';
import { PendingRecipeList } from '../../complex/pending-recipe-list/pending-recipe-list';
import { RecipeFormDialog } from '../../complex/recipe-form-dialog/recipe-form-dialog';
import { Icon } from '../../icon';
import {
  Meal,
  MealPlanRequest,
  MEAL_SLOT_LABELS,
  MEAL_SLOTS,
  MealSlot,
  PendingRecipe,
  Recipe,
  RECIPE_CATEGORIES,
  RECIPE_CATEGORY_LABELS,
  RecipeCategory,
} from '../../models';
import { CalendarState, CHECKED_ELSEWHERE, MealService, ToastService } from '../../services';
import { sameDay, toISO, weekRange } from '../../utils/date-utils';

/** How often the meals screen loads the plan again, for what was added elsewhere. */
const REFRESH_MS = 60_000;
/** How often it asks whether Hermes has answered, while it is planning. */
const PLAN_CHECK_MS = 5_000;

/** A section of the recipe box to show: one of them, the recipes in none, or all. */
type BoxSection = RecipeCategory | 'none' | 'all';

/**
 * The week's meals as a grid: a column a day (Sunday first), a row a slot. Tapping an empty cell plans a meal
 * there; tapping a meal changes it. The + button adds a meal or a recipe, and Recipes opens the recipe box, in
 * sections (breakfast, lunch, dinner, snacks, dessert, and the recipes in none), under the recipes waiting for review
 * (read on the phone, or sent by Hermes), which open in the recipe form to be checked.
 * Reading recipes from links and photos is on the phone (the companion app), where they are easier to come by.
 * Plan with AI asks Hermes to fill empty meals; its picks show as suggestions, kept or removed one by one or all at
 * once from the bar above the grid.
 */
@Component({
  imports: [
    Drawer,
    FloatingActionButton,
    Icon,
    MealFormDialog,
    MealPlanAiDialog,
    PendingRecipeList,
    RecipeDetailDialog,
    RecipeFormDialog,
  ],
  selector: 'hl-meals',
  styleUrl: './meals.scss',
  templateUrl: './meals.html',
})
export class Meals {
  private readonly mealService = inject(MealService);
  private readonly toast = inject(ToastService);
  private readonly calendar = inject(CalendarState);

  protected readonly slots = MEAL_SLOTS;
  protected readonly slotLabels = MEAL_SLOT_LABELS;
  protected readonly weekStart = this.mealService.weekStart;
  protected readonly recipes = this.mealService.recipes;
  protected readonly pending = this.mealService.pending;
  protected readonly loading = this.mealService.loadingWeek;

  protected readonly fabActions: FabAction[] = [
    { id: 'meal', icon: 'meals', label: 'Plan a meal' },
    { id: 'recipe', icon: 'plus', label: 'New recipe' },
    { id: 'ai', icon: 'sparkles', label: 'Plan with AI' },
  ];

  // --- Plan with AI ---
  protected readonly planAiOpen = signal(false);
  protected readonly planning = this.mealService.planning;
  /** Hermes' suggestions in the shown week. */
  protected readonly suggestedCount = computed(() => this.mealService.meals().filter((m) => m.suggested).length);
  /** Keep all / Clear is being done: the bar's buttons wait. */
  protected readonly settling = signal(false);

  /** The week's days, each with whether it is today. */
  protected readonly days = computed(() => {
    const start = this.weekStart();
    const today = this.calendar.today();
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { date, iso: toISO(date), today: sameDay(date, today) };
    });
  });

  /** The week's meals by "YYYY-MM-DD|slot". */
  protected readonly cells = computed(() => {
    const map = new Map<string, Meal[]>();
    for (const meal of this.mealService.meals()) {
      const key = `${meal.date}|${meal.slot}`;
      map.set(key, [...(map.get(key) ?? []), meal]);
    }
    return map;
  });

  protected readonly isThisWeek = computed(() => sameDay(this.weekStart(), weekRange(this.calendar.today()).start));

  protected readonly weekLabel = computed(() => {
    const start = this.weekStart();
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const sameMonth = start.getMonth() === end.getMonth();
    const month = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
    const endFormat = sameMonth ? new Intl.DateTimeFormat(undefined, { day: 'numeric' }) : month;
    return `${month.format(start)} – ${endFormat.format(end)}, ${end.getFullYear()}`;
  });

  private readonly weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  protected dayName = (d: Date) => this.weekday.format(d);

  // --- the recipe box ---
  protected readonly boxOpen = signal(false);
  protected readonly search = signal('');
  /** The section shown: one of them, those in none ('none'), or all of them, each under its heading. */
  protected readonly section = signal<BoxSection>('all');
  protected readonly foundRecipes = computed(() => {
    const words = this.search().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.recipes();
    return this.recipes().filter((r) => {
      const text = `${r.title} ${r.ingredients.join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
  });

  /** The section chips, each with how many recipes it holds. "Unsorted" only shows when some are in none. */
  protected readonly sectionChips = computed(() => {
    const recipes = this.recipes();
    const count = (key: RecipeCategory | null) => recipes.filter((r) => r.category === key).length;
    const chips: { key: BoxSection; label: string; count: number }[] = [
      { key: 'all', label: 'All', count: recipes.length },
      ...RECIPE_CATEGORIES.map((c) => ({ key: c, label: RECIPE_CATEGORY_LABELS[c], count: count(c) })),
    ];
    const unsorted = count(null);
    if (unsorted || this.section() === 'none') chips.push({ key: 'none', label: 'Unsorted', count: unsorted });
    return chips;
  });

  /** What the box lists: the found recipes by section (headings only when showing all of them). */
  protected readonly boxGroups = computed(() => {
    const found = this.foundRecipes();
    const shown = this.section();
    const groups = [
      ...RECIPE_CATEGORIES.map((c) => ({ key: c as BoxSection, label: RECIPE_CATEGORY_LABELS[c] })),
      { key: 'none' as BoxSection, label: 'Unsorted' },
    ]
      .filter((g) => shown === 'all' || shown === g.key)
      .map((g) => ({ ...g, recipes: found.filter((r) => (r.category ?? 'none') === g.key) }))
      .filter((g) => g.recipes.length);
    return { headings: shown === 'all', groups, empty: !groups.length };
  });

  // --- dialogs ---
  protected readonly mealFormOpen = signal(false);
  protected readonly editingMeal = signal<Meal | null>(null);
  protected readonly newMeal = signal<{ date: string | null; slot: MealSlot | null; recipeId: number | null }>({
    date: null,
    slot: null,
    recipeId: null,
  });
  protected readonly recipeFormOpen = signal(false);
  protected readonly editingRecipe = signal<Recipe | null>(null);
  protected readonly reviewing = signal<PendingRecipe | null>(null);
  /** A recipe to review is being asked for: a second tap meanwhile is ignored. */
  private readonly opening = signal(false);
  protected readonly detailOpen = signal(false);
  protected readonly shownRecipe = signal<Recipe | null>(null);
  /** The shown recipe's web page is a link only on a phone, opened from the recipe box: the kiosk never gets a browser. */
  protected readonly showRecipeLink = signal(false);

  constructor() {
    // What was added on another screen (a recipe saved and planned from the phone) shows up here: now, as it may
    // have been since they were last loaded, then every minute, as the calendar does, and when the screen is
    // looked at again after being hidden
    this.mealService.refresh();
    // The review notification's click (app.ts): opens the recipe it names as the server has it now (review), or
    // the recipe box when it names none
    effect(() => {
      const request = this.mealService.reviewRequest();
      if (!request) return;
      this.mealService.reviewRequest.set(null);
      untracked(() => {
        if (request.pendingId === null) this.showBox();
        else void this.review(request.pendingId);
      });
    });
    const timer = setInterval(() => this.mealService.refresh(), REFRESH_MS);
    // Whether Hermes is planning (it may have been asked from another screen, or before a reload), then, while it
    // is, whether it has answered
    void this.checkPlan();
    const planTimer = setInterval(() => {
      if (this.planning()) void this.checkPlan();
    }, PLAN_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') this.mealService.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearInterval(planTimer);
      document.removeEventListener('visibilitychange', onVisible);
    });
  }

  protected moveWeek(weeks: number) {
    const s = this.weekStart();
    this.weekStart.set(new Date(s.getFullYear(), s.getMonth(), s.getDate() + weeks * 7));
  }

  protected thisWeek() {
    this.weekStart.set(weekRange(this.calendar.today()).start);
  }

  protected mealsIn(iso: string, slot: MealSlot): Meal[] {
    return this.cells().get(`${iso}|${slot}`) ?? [];
  }

  protected recipeOf(meal: Meal): Recipe | undefined {
    return meal.recipe_id ? this.recipes().find((r) => r.id === meal.recipe_id) : undefined;
  }

  /** A day in the shown week to plan on: today when it is in it, else the first day. */
  private defaultDay(): string {
    const today = this.days().find((d) => d.today);
    return (today ?? this.days()[0]).iso;
  }

  /** Plans a recipe from the box: in its own section's slot when it has one (dinner for desserts and the rest). */
  protected planRecipe(recipe: Recipe) {
    this.planMeal(null, MEAL_SLOTS.find((s) => s === recipe.category) ?? null, recipe.id);
  }

  protected planMeal(date: string | null = null, slot: MealSlot | null = null, recipeId: number | null = null) {
    this.editingMeal.set(null);
    this.newMeal.set({ date: date ?? this.defaultDay(), slot, recipeId });
    this.mealFormOpen.set(true);
  }

  protected editMeal(meal: Meal) {
    this.editingMeal.set(meal);
    this.mealFormOpen.set(true);
  }

  protected newRecipe() {
    this.editingRecipe.set(null);
    this.reviewing.set(null);
    this.recipeFormOpen.set(true);
  }

  protected editRecipe(recipe: Recipe) {
    this.editingRecipe.set(recipe);
    this.reviewing.set(null);
    this.recipeFormOpen.set(true);
  }

  /**
   * Opens a recipe waiting for review in the recipe form, to save or discard (or close, to leave it waiting). It
   * is asked for from the server first: the list here can be a minute old, and one saved or discarded on another
   * screen meanwhile is said to be, with the recipe box shown instead.
   */
  protected async review(which: PendingRecipe | number) {
    const id = typeof which === 'number' ? which : which.id;
    if (this.opening()) return;
    this.opening.set(true);
    let pending: PendingRecipe | null;
    try {
      pending = await this.mealService.latestPending(id);
    } finally {
      this.opening.set(false);
    }
    if (!pending) {
      this.toast.show(CHECKED_ELSEWHERE);
      this.showBox();
      return;
    }
    this.editingRecipe.set(null);
    this.reviewing.set(pending);
    this.recipeFormOpen.set(true);
  }

  private showBox() {
    this.section.set('all');
    this.boxOpen.set(true);
  }

  protected showRecipe(recipe: Recipe | number, fromBox = false) {
    const found = typeof recipe === 'number' ? this.recipes().find((r) => r.id === recipe) : recipe;
    if (!found) return;
    this.shownRecipe.set(found);
    this.showRecipeLink.set(fromBox && isPhoneSized());
    this.detailOpen.set(true);
  }

  /** After changing a recipe, the one shown is the new version. */
  protected onRecipeSaved(recipe: Recipe) {
    if (this.shownRecipe()?.id === recipe.id) this.shownRecipe.set(recipe);
  }

  protected onFab(id: string) {
    if (id === 'meal') this.planMeal();
    else if (id === 'recipe') this.newRecipe();
    else if (id === 'ai') this.planAiOpen.set(true);
  }

  protected onPlanSent(plan: MealPlanRequest) {
    const count = plan.criteria.days.length * plan.criteria.slots.length;
    this.toast.show({
      title: 'Sent to Hermes',
      description: `Its picks for up to ${count} meal${count === 1 ? '' : 's'} will show here as suggestions.`,
    });
  }

  /** Says how a request Hermes was working on ended, once it has. */
  private async checkPlan() {
    const ended = await this.mealService.checkPlan();
    if (!ended) return;
    if (ended.status === 'done') {
      this.toast.show({
        title: `Hermes suggested ${ended.suggested} meal${ended.suggested === 1 ? '' : 's'}`,
        description: ended.message ?? 'Tap one to keep or change it, or keep them all.',
        kind: 'success',
      });
    } else {
      this.toast.show({
        title: 'Hermes couldn’t plan the meals',
        description: ended.message ?? undefined,
        kind: 'error',
      });
    }
  }

  protected async keepSuggestions() {
    await this.settle(() => this.mealService.keepSuggestions(), 'Could not keep the suggestions');
  }

  protected async clearSuggestions() {
    await this.settle(() => this.mealService.clearSuggestions(), 'Could not clear the suggestions');
  }

  private async settle(action: () => Promise<void>, failed: string) {
    if (this.settling()) return;
    this.settling.set(true);
    try {
      await action();
    } catch (err) {
      this.toast.show({ title: failed, description: err instanceof Error ? err.message : undefined, kind: 'error' });
    } finally {
      this.settling.set(false);
    }
  }

  protected recipeMeta(r: Recipe): string {
    const total = (r.prep_minutes ?? 0) + (r.cook_minutes ?? 0);
    const parts = [];
    if (total) parts.push(formatMinutes(total));
    if (r.ingredients.length) parts.push(`${r.ingredients.length} ingredients`);
    return parts.join(' · ');
  }
}

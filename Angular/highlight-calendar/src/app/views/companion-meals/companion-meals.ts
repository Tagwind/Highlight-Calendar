import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { FabAction, FloatingActionButton } from '../../base-components';
import { MealFormDialog } from '../../complex/meal-form-dialog/meal-form-dialog';
import { MealPlanAiDialog, planEndedToast, planSentToast } from '../../complex/meal-plan-ai-dialog/meal-plan-ai-dialog';
import { RecipeDetailDialog } from '../../complex/recipe-detail-dialog/recipe-detail-dialog';
import { RecipeFormDialog } from '../../complex/recipe-form-dialog/recipe-form-dialog';
import { Icon } from '../../icon';
import { Meal, MEAL_SLOT_LABELS, MEAL_SLOTS, MealPlanRequest, MealSlot, Recipe } from '../../models';
import { CalendarState, FALLBACK_REFRESH_MS, LiveUpdatesService, MealService, ToastService } from '../../services';
import { sameDay, toISO, weekRange } from '../../utils/date-utils';
import { recipePicture } from '../../utils/recipe-picture';

/** How often the plan is loaded again, for what was planned on the big screen. */
/** How often it asks whether Hermes has answered, while it is planning. */
const PLAN_CHECK_MS = 5_000;

const DAY_NAME = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const MONTH_DAY = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/**
 * The companion app's meal plan: the week a day under the next, each day's meals in slot order. Tapping a meal
 * changes it (or opens its recipe from the form); a day's + plans one on it. The + button plans a meal or asks
 * Hermes to plan the week (Plan with AI), whose suggestions are kept or cleared all at once from the bar on top, or
 * one by one by tapping them.
 */
@Component({
  imports: [FloatingActionButton, Icon, MealFormDialog, MealPlanAiDialog, RecipeDetailDialog, RecipeFormDialog],
  selector: 'hl-companion-meals',
  styleUrl: './companion-meals.scss',
  templateUrl: './companion-meals.html',
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class CompanionMeals {
  /** The recipe's picture: the copy kept in the database, else its web address. */
  protected readonly picture = recipePicture;
  private readonly mealService = inject(MealService);
  private readonly calendar = inject(CalendarState);
  private readonly toast = inject(ToastService);

  protected readonly slotLabels = MEAL_SLOT_LABELS;
  protected readonly weekStart = this.mealService.weekStart;
  protected readonly recipes = this.mealService.recipes;
  protected readonly loading = this.mealService.loadingWeek;
  protected readonly planning = this.mealService.planning;
  protected readonly suggestedCount = computed(() => this.mealService.meals().filter((m) => m.suggested).length);
  /** Keep all / Clear is being done: the bar's buttons wait. */
  protected readonly settling = signal(false);

  protected readonly fabActions: FabAction[] = [
    { id: 'meal', icon: 'meals', label: 'Plan a meal' },
    { id: 'ai', icon: 'sparkles', label: 'Plan with AI' },
  ];

  protected readonly isThisWeek = computed(() => sameDay(this.weekStart(), weekRange(this.calendar.today()).start));

  protected readonly weekLabel = computed(() => {
    const start = this.weekStart();
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    return start.getMonth() === end.getMonth()
      ? `${MONTH_DAY.format(start)} – ${end.getDate()}`
      : `${MONTH_DAY.format(start)} – ${MONTH_DAY.format(end)}`;
  });

  /** The week's days, each with its meals in slot order. */
  protected readonly days = computed(() => {
    const start = this.weekStart();
    const today = this.calendar.today();
    const order = (m: Meal) => MEAL_SLOTS.indexOf(m.slot);
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const iso = toISO(date);
      return {
        date,
        iso,
        today: sameDay(date, today),
        name: DAY_NAME.format(date),
        short: MONTH_DAY.format(date),
        meals: this.mealService
          .meals()
          .filter((m) => m.date === iso)
          .sort((a, b) => order(a) - order(b) || a.id - b.id),
      };
    });
  });

  // --- dialogs ---
  protected readonly mealFormOpen = signal(false);
  protected readonly editingMeal = signal<Meal | null>(null);
  protected readonly newMeal = signal<{ date: string | null; slot: MealSlot | null; recipeId: number | null }>({
    date: null,
    slot: null,
    recipeId: null,
  });
  protected readonly planAiOpen = signal(false);
  protected readonly detailOpen = signal(false);
  protected readonly shownRecipe = signal<Recipe | null>(null);
  protected readonly recipeFormOpen = signal(false);
  protected readonly editingRecipe = signal<Recipe | null>(null);

  constructor() {
    this.mealService.refresh();
    const timer = setInterval(() => this.mealService.refresh(), FALLBACK_REFRESH_MS);
    // Hermes answered (its suggestions arrive through the API), or a plan was asked for on another screen
    inject(LiveUpdatesService).on(['meal_plans'], () => void this.checkPlan());
    // Whether Hermes is planning (perhaps asked on the big screen), then, while it is, whether it has answered
    void this.checkPlan();
    const planTimer = setInterval(() => {
      if (this.planning()) void this.checkPlan();
    }, PLAN_CHECK_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearInterval(planTimer);
    });
  }

  protected onVisibility() {
    if (document.visibilityState === 'visible') this.mealService.refresh();
  }

  protected moveWeek(weeks: number) {
    const s = this.weekStart();
    this.weekStart.set(new Date(s.getFullYear(), s.getMonth(), s.getDate() + weeks * 7));
  }

  protected thisWeek() {
    this.weekStart.set(weekRange(this.calendar.today()).start);
  }

  protected recipeOf(meal: Meal): Recipe | undefined {
    return meal.recipe_id ? this.recipes().find((r) => r.id === meal.recipe_id) : undefined;
  }

  protected planMeal(date: string | null = null, slot: MealSlot | null = null, recipeId: number | null = null) {
    const today = this.days().find((d) => d.today);
    this.editingMeal.set(null);
    this.newMeal.set({ date: date ?? (today ?? this.days()[0]).iso, slot, recipeId });
    this.mealFormOpen.set(true);
  }

  protected editMeal(meal: Meal) {
    this.editingMeal.set(meal);
    this.mealFormOpen.set(true);
  }

  /** The recipe a meal is made from, opened from the meal form. */
  protected showRecipe(id: number) {
    const found = this.recipes().find((r) => r.id === id);
    if (!found) return;
    this.shownRecipe.set(found);
    this.detailOpen.set(true);
  }

  /** Plans the recipe shown, in its own section's slot when it has one. */
  protected planRecipe(recipe: Recipe) {
    this.planMeal(null, MEAL_SLOTS.find((s) => s === recipe.category) ?? null, recipe.id);
  }

  protected editRecipe(recipe: Recipe) {
    this.editingRecipe.set(recipe);
    this.recipeFormOpen.set(true);
  }

  /** After changing a recipe, the one shown is the new version. */
  protected onRecipeSaved(recipe: Recipe) {
    if (this.shownRecipe()?.id === recipe.id) this.shownRecipe.set(recipe);
  }

  protected onFab(id: string) {
    if (id === 'meal') this.planMeal();
    else if (id === 'ai') this.planAiOpen.set(true);
  }

  protected onPlanSent(plan: MealPlanRequest) {
    this.toast.show(planSentToast(plan));
  }

  private async checkPlan() {
    const ended = await this.mealService.checkPlan();
    if (ended) this.toast.show(planEndedToast(ended));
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
}

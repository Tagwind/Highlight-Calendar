import { Component, computed, inject, signal } from '@angular/core';
import { Drawer, FabAction, FloatingActionButton } from '../../base-components';
import { MealFormDialog } from '../../complex/meal-form-dialog/meal-form-dialog';
import { formatMinutes, RecipeDetailDialog } from '../../complex/recipe-detail-dialog/recipe-detail-dialog';
import { RecipeFormDialog } from '../../complex/recipe-form-dialog/recipe-form-dialog';
import { Icon } from '../../icon';
import { Meal, MEAL_SLOT_LABELS, MEAL_SLOTS, MealSlot, Recipe } from '../../models';
import { CalendarState, MealService } from '../../services';
import { sameDay, toISO, weekRange } from '../../utils/date-utils';

/**
 * The week's meals as a grid: a column a day (Sunday first), a row a slot. Tapping an empty cell plans a meal
 * there; tapping a meal changes it. The + button adds a meal or a recipe, and Recipes opens the recipe box.
 * Reading recipes from links and photos is on the phone (the companion app), where they are easier to come by.
 */
@Component({
  imports: [Drawer, FloatingActionButton, Icon, MealFormDialog, RecipeDetailDialog, RecipeFormDialog],
  selector: 'hl-meals',
  styleUrl: './meals.scss',
  templateUrl: './meals.html',
})
export class Meals {
  private readonly mealService = inject(MealService);
  private readonly calendar = inject(CalendarState);

  protected readonly slots = MEAL_SLOTS;
  protected readonly slotLabels = MEAL_SLOT_LABELS;
  protected readonly weekStart = this.mealService.weekStart;
  protected readonly recipes = this.mealService.recipes.value;
  protected readonly loading = computed(() => this.mealService.meals.isLoading());

  protected readonly fabActions: FabAction[] = [
    { id: 'meal', icon: 'meals', label: 'Plan a meal' },
    { id: 'recipe', icon: 'plus', label: 'New recipe' },
  ];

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
    for (const meal of this.mealService.meals.value()) {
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
  protected readonly foundRecipes = computed(() => {
    const words = this.search().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return this.recipes();
    return this.recipes().filter((r) => {
      const text = `${r.title} ${r.ingredients.join(' ')}`.toLowerCase();
      return words.every((w) => text.includes(w));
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
  protected readonly recipeFormOpen = signal(false);
  protected readonly editingRecipe = signal<Recipe | null>(null);
  protected readonly detailOpen = signal(false);
  protected readonly shownRecipe = signal<Recipe | null>(null);

  constructor() {
    // Something may have been added from the phone since they were last loaded
    this.mealService.meals.reload();
    this.mealService.recipes.reload();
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
    this.recipeFormOpen.set(true);
  }

  protected editRecipe(recipe: Recipe) {
    this.editingRecipe.set(recipe);
    this.recipeFormOpen.set(true);
  }

  protected showRecipe(recipe: Recipe | number) {
    const found = typeof recipe === 'number' ? this.recipes().find((r) => r.id === recipe) : recipe;
    if (!found) return;
    this.shownRecipe.set(found);
    this.detailOpen.set(true);
  }

  /** After changing a recipe, the one shown is the new version. */
  protected onRecipeSaved(recipe: Recipe) {
    if (this.shownRecipe()?.id === recipe.id) this.shownRecipe.set(recipe);
  }

  protected onFab(id: string) {
    if (id === 'meal') this.planMeal();
    else if (id === 'recipe') this.newRecipe();
  }

  protected recipeMeta(r: Recipe): string {
    const total = (r.prep_minutes ?? 0) + (r.cook_minutes ?? 0);
    const parts = [];
    if (total) parts.push(formatMinutes(total));
    if (r.ingredients.length) parts.push(`${r.ingredients.length} ingredients`);
    return parts.join(' · ');
  }
}

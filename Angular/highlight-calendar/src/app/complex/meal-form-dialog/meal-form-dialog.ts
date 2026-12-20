import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { DatePicker, DatePickerValue, Dialog, DropDown, DropDownOption } from '../../base-components';
import { Meal, MEAL_SLOT_LABELS, MEAL_SLOTS, MealSlot, RECIPE_CATEGORY_LABELS } from '../../models';
import { MealService } from '../../services';
import { parseISO, toISO } from '../../utils/date-utils';

/**
 * Dialog for planning a meal, or changing or removing one: what it is (a recipe from the recipe box, or just typed),
 * the day and the slot.
 *   new:  <hl-meal-form-dialog [(open)]="open" [date]="'2026-12-18'" slot="dinner" />
 *   edit: <hl-meal-form-dialog [(open)]="open" [meal]="meal" />
 * [recipeId] starts a new meal with that recipe chosen. A meal Hermes suggested (Plan with AI) is kept by saving it.
 */
@Component({
  selector: 'hl-meal-form-dialog',
  imports: [DatePicker, Dialog, DropDown],
  templateUrl: './meal-form-dialog.html',
  styleUrl: './meal-form-dialog.scss',
})
export class MealFormDialog {
  readonly open = model(false);
  /** The meal being changed; null to plan a new one. */
  readonly meal = input<Meal | null>(null);
  /** For a new meal: the day (YYYY-MM-DD), slot and recipe it starts with. */
  readonly date = input<string | null>(null);
  readonly slot = input<MealSlot | null>(null);
  readonly recipeId = input<number | null>(null);

  /** The meal's recipe should be shown (its id). */
  readonly viewRecipe = output<number>();

  private readonly meals = inject(MealService);

  protected readonly slots = MEAL_SLOTS;
  protected readonly slotLabels = MEAL_SLOT_LABELS;

  protected readonly title = signal('');
  protected readonly day = signal<Date | null>(null);
  protected readonly chosenSlot = signal<MealSlot>('dinner');
  protected readonly recipe = signal<string | null>(null);
  protected readonly notes = signal('');

  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly editing = computed(() => this.meal() !== null);
  /** A meal Hermes suggested: saving it keeps it (the server takes any change as keeping it). */
  protected readonly suggested = computed(() => !!this.meal()?.suggested);
  protected readonly titleError = computed(() => this.submitted() && !this.title().trim() && !this.recipe());
  protected readonly dayError = computed(() => this.submitted() && !this.day());

  /** The recipe box, the slot's own section first (breakfasts for breakfast), each found by its section's name too. */
  protected readonly recipeOptions = computed<DropDownOption[]>(() => {
    const slot = this.chosenSlot();
    const recipes = this.meals.recipes();
    const ordered = [...recipes.filter((r) => r.category === slot), ...recipes.filter((r) => r.category !== slot)];
    return [
      { value: '', label: 'No recipe' },
      ...ordered.map((r) => ({
        value: String(r.id),
        label: r.title,
        keywords: r.category ? RECIPE_CATEGORY_LABELS[r.category] : undefined,
      })),
    ];
  });

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    const meal = this.meal();
    const recipeId = meal ? meal.recipe_id : this.recipeId();
    this.title.set(meal?.title ?? (recipeId ? (this.recipeTitle(recipeId) ?? '') : ''));
    this.day.set(parseISO(meal?.date ?? this.date() ?? '') ?? null);
    this.chosenSlot.set(meal?.slot ?? this.slot() ?? 'dinner');
    this.recipe.set(recipeId ? String(recipeId) : null);
    this.notes.set(meal?.notes ?? '');
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
  }

  private recipeTitle(id: number | string | null): string | null {
    return this.meals.recipes().find((r) => r.id === Number(id))?.title ?? null;
  }

  /** Choosing a recipe names the meal after it, unless it was given a name of its own. */
  protected onRecipe(value: string | string[] | null) {
    const next = typeof value === 'string' && value ? value : null;
    const previousTitle = this.recipeTitle(this.recipe());
    if (next && (!this.title().trim() || this.title() === previousTitle)) this.title.set(this.recipeTitle(next) ?? '');
    this.recipe.set(next);
  }

  protected onDay(value: DatePickerValue) {
    this.day.set(value instanceof Date ? value : null);
  }

  protected openRecipe() {
    const id = Number(this.recipe());
    if (!id) return;
    this.open.set(false);
    this.viewRecipe.emit(id);
  }

  protected async onSubmit(event: Event) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problem.set(null);
    const day = this.day();
    if (this.titleError() || !day) return;
    const input = {
      date: toISO(day),
      slot: this.chosenSlot(),
      title: this.title().trim() || null,
      recipe_id: this.recipe() ? Number(this.recipe()) : null,
      notes: this.notes().trim() || null,
    };
    this.saving.set(true);
    try {
      const meal = this.meal();
      if (meal) await this.meals.updateMeal(meal.id, input);
      else await this.meals.addMeal(input);
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The meal could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  protected async remove() {
    const meal = this.meal();
    if (!meal || this.saving()) return;
    this.saving.set(true);
    try {
      await this.meals.removeMeal(meal.id);
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The meal could not be removed.');
    } finally {
      this.saving.set(false);
    }
  }
}

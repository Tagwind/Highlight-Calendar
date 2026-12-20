import { Component, inject, signal } from '@angular/core';
import { FloatingActionButton } from '../../base-components';
import { MealFormDialog } from '../../complex/meal-form-dialog/meal-form-dialog';
import { BoxSection, RecipeBox } from '../../complex/recipe-box/recipe-box';
import { RecipeDetailDialog } from '../../complex/recipe-detail-dialog/recipe-detail-dialog';
import { RecipeFormDialog } from '../../complex/recipe-form-dialog/recipe-form-dialog';
import { MEAL_SLOTS, MealSlot, Recipe } from '../../models';
import { MealService } from '../../services';
import { toISO } from '../../utils/date-utils';

/**
 * The companion app's recipe box: search it, browse it by section, and open a recipe to read (with a link to its
 * web page, as this is a phone), put on the meal plan, change or delete. + adds one by hand; reading one from a link
 * or a photo stays on the home tiles.
 */
@Component({
  imports: [FloatingActionButton, MealFormDialog, RecipeBox, RecipeDetailDialog, RecipeFormDialog],
  selector: 'hl-companion-recipes',
  styleUrl: './companion-recipes.scss',
  templateUrl: './companion-recipes.html',
})
export class CompanionRecipes {
  private readonly meals = inject(MealService);
  protected readonly recipes = this.meals.recipes;

  protected readonly section = signal<BoxSection>('all');

  protected readonly detailOpen = signal(false);
  protected readonly shownRecipe = signal<Recipe | null>(null);

  protected readonly formOpen = signal(false);
  /** The recipe open in the form, or null when adding one. */
  protected readonly editingRecipe = signal<Recipe | null>(null);

  protected readonly mealFormOpen = signal(false);
  /** The new meal the meal form starts with: a recipe from the box, today. */
  protected readonly planned = signal<{ date: string; slot: MealSlot | null; recipeId: number | null }>({
    date: toISO(new Date()),
    slot: null,
    recipeId: null,
  });

  constructor() {
    // Recipes may have been added or changed on the big screen since they were last loaded
    this.meals.refresh();
  }

  /** Opens a recipe to read: one picked from the box, or the one a meal in the meal form is made from (its id). */
  protected show(recipe: Recipe | number) {
    const found = typeof recipe === 'number' ? this.recipes().find((r) => r.id === recipe) : recipe;
    if (!found) return;
    this.shownRecipe.set(found);
    this.detailOpen.set(true);
  }

  protected add() {
    this.editingRecipe.set(null);
    this.formOpen.set(true);
  }

  protected edit(recipe: Recipe) {
    this.editingRecipe.set(recipe);
    this.formOpen.set(true);
  }

  /** Plans the recipe for today, in its own section's slot when it has one (dinner for desserts and the rest). */
  protected plan(recipe: Recipe) {
    this.planned.set({
      date: toISO(new Date()),
      slot: MEAL_SLOTS.find((s) => s === recipe.category) ?? null,
      recipeId: recipe.id,
    });
    this.mealFormOpen.set(true);
  }

  /** After changing a recipe, the one shown is the new version. */
  protected onSaved(recipe: Recipe) {
    if (this.shownRecipe()?.id === recipe.id) this.shownRecipe.set(recipe);
  }
}

import { inject, Injectable, resource, signal } from '@angular/core';
import { Meal, MealInput, Recipe, RecipeDraft, RecipeInput } from '../models';
import { toISO, weekRange } from '../utils/date-utils';
import { shrinkImage } from '../utils/image';
import { ApiClient } from './api-client';

/** Sorts meals the way the server lists them: by day, then slot, then when they were added. */
const SLOT_ORDER = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 } as const;
const byPlan = (a: Meal, b: Meal) =>
  a.date.localeCompare(b.date) || SLOT_ORDER[a.slot] - SLOT_ORDER[b.slot] || a.id - b.id;
const byTitle = (a: Recipe, b: Recipe) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) || a.id - b.id;

/**
 * The recipe box and the meal plan. `weekStart` (a Sunday) picks the week of meals loaded; the meals screen moves
 * it. Recipes are read from a web page, copied text or a photo as drafts (fromUrl, fromText, fromPhoto), which
 * the recipe form saves.
 */
@Injectable({ providedIn: 'root' })
export class MealService {
  private readonly api = inject(ApiClient);

  /** The Sunday the loaded week starts on. */
  readonly weekStart = signal(weekRange(new Date()).start);

  /** The meals planned for the week starting on weekStart. */
  readonly meals = resource({
    params: () => this.weekStart(),
    loader: ({ params: start, abortSignal }) => {
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
      const qs = new URLSearchParams({ start: toISO(start), end: toISO(end) });
      return this.api.get<Meal[]>(`/api/meals?${qs}`, { signal: abortSignal });
    },
    defaultValue: [],
  });

  /** Every recipe, by name. */
  readonly recipes = resource({
    loader: ({ abortSignal }) => this.api.get<Recipe[]>('/api/recipes', { signal: abortSignal }),
    defaultValue: [],
  });

  // --- meals ---

  async addMeal(input: MealInput): Promise<Meal> {
    const meal = await this.api.send<Meal>('POST', '/api/meals', input);
    if (this.inWeek(meal.date)) this.meals.set([...this.meals.value(), meal].sort(byPlan));
    return meal;
  }

  async updateMeal(id: number, input: Partial<MealInput>): Promise<Meal> {
    const meal = await this.api.send<Meal>('PATCH', `/api/meals/${id}`, input);
    const others = this.meals.value().filter((m) => m.id !== id);
    this.meals.set((this.inWeek(meal.date) ? [...others, meal] : others).sort(byPlan));
    return meal;
  }

  async removeMeal(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/meals/${id}`);
    this.meals.set(this.meals.value().filter((m) => m.id !== id));
  }

  // --- recipes ---

  async addRecipe(input: RecipeInput): Promise<Recipe> {
    const recipe = await this.api.send<Recipe>('POST', '/api/recipes', input);
    this.recipes.set([...this.recipes.value(), recipe].sort(byTitle));
    return recipe;
  }

  async updateRecipe(id: number, input: Partial<RecipeInput>): Promise<Recipe> {
    const recipe = await this.api.send<Recipe>('PATCH', `/api/recipes/${id}`, input);
    this.recipes.set([...this.recipes.value().filter((r) => r.id !== id), recipe].sort(byTitle));
    return recipe;
  }

  /** Deletes a recipe. Meals planned with it stay, by their title, without the link. */
  async removeRecipe(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/recipes/${id}`);
    this.recipes.set(this.recipes.value().filter((r) => r.id !== id));
    this.meals.set(this.meals.value().map((m) => (m.recipe_id === id ? { ...m, recipe_id: null } : m)));
  }

  /** Reads the recipe on a web page. Nothing is saved: the draft goes to the recipe form. */
  async fromUrl(url: string, signal?: AbortSignal): Promise<RecipeDraft> {
    const { recipe } = await this.api.send<{ recipe: RecipeDraft }>('POST', '/api/recipes/from-url', { url }, { signal });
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

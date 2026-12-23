/** The parts of a day a meal is planned for, in the order they are shown. */
export const MEAL_SLOTS = ['breakfast', 'lunch', 'dinner', 'snack'] as const;
export type MealSlot = (typeof MEAL_SLOTS)[number];

export const MEAL_SLOT_LABELS: Record<MealSlot, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snack',
};

/** The recipe box's sections, in the order they are shown. A meal slot of the same name plans from it first. */
export const RECIPE_CATEGORIES = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'] as const;
export type RecipeCategory = (typeof RECIPE_CATEGORIES)[number];

export const RECIPE_CATEGORY_LABELS: Record<RecipeCategory, string> = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  dinner: 'Dinner',
  snack: 'Snacks',
  dessert: 'Dessert',
};

/** Where a recipe came from. */
export type RecipeSource = 'manual' | 'url' | 'photo' | 'email' | 'chat';

/**
 * A recipe as the recipe form edits it, and as /api/recipes/from-url and /from-image give it back (a draft, not
 * saved yet). Anything not known is null, or an empty list.
 */
export interface RecipeDraft {
  title: string | null;
  description: string | null;
  /** One line per ingredient, with its amount. */
  ingredients: string[];
  /** The method, one line per step, in order. */
  steps: string[];
  /** Its section of the recipe box; null when it is in none. */
  category: RecipeCategory | null;
  /** As written: "4", "Makes 24 cookies". */
  servings: string | null;
  prep_minutes: number | null;
  cook_minutes: number | null;
  image_url: string | null;
  /**
   * The picture kept in the calendar's database (GET /api/recipe-images/<id>), shown in place of image_url: a copy
   * of that picture, or the photo the recipe was read from. Null until it is fetched, or when pictures aren't kept.
   */
  image_id?: number | null;
  /** The web page it was read from. */
  source_url: string | null;
  notes: string | null;
}

/** A recipe in the recipe box. Mirrors /api/recipes. */
export interface Recipe extends RecipeDraft {
  id: number;
  title: string;
  source: RecipeSource;
  /** e.g. who emailed it. */
  source_detail: string | null;
  created_at: string;
  updated_at: string;
}

/** Body for POST /api/recipes (and, any part of it, PATCH /api/recipes/:id). */
export interface RecipeInput extends RecipeDraft {
  title: string;
  source?: RecipeSource;
  source_detail?: string | null;
  /** The recipe waiting for review this is: taken off that list as it is added. */
  pending_id?: number;
}

/** Settings › General › Recipes, from /api/settings/recipes. */
export interface RecipeSettings {
  /** Recipe pictures are kept in the calendar's database (and so in its backups), not only linked to. */
  keep_pictures: boolean;
  /** How many pictures are kept, and their size in bytes. */
  saved_pictures: number;
  saved_bytes: number;
}

/** Why a recipe may be one already kept: the same web page, the same (or a very similar) name, the same ingredients. */
export type DuplicateReason = 'url' | 'name' | 'ingredients';

/** A recipe a new one may duplicate: in the recipe box, or another one waiting for review. */
export interface RecipeDuplicate {
  kind: 'recipe' | 'pending';
  id: number;
  title: string;
  reason: DuplicateReason;
}

/** A recipe read from a page, text or photo (or sent by Hermes), waiting to be checked. Mirrors /api/pending-recipes. */
export interface PendingRecipe {
  id: number;
  /** As read, with any changes made before the form was closed. */
  recipe: RecipeDraft;
  source: RecipeSource;
  source_detail: string | null;
  created_at: string;
  updated_at: string;
  duplicates: RecipeDuplicate[];
}

/** One thing planned for a day and slot. Mirrors /api/meals. */
export interface Meal {
  id: number;
  /** YYYY-MM-DD */
  date: string;
  slot: MealSlot;
  title: string;
  /** The recipe it is made from; null when it has none, or the recipe was deleted. */
  recipe_id: number | null;
  notes: string | null;
  /** Suggested by Hermes (Plan with AI): shown apart until it is kept (any change keeps it) or removed. */
  suggested: boolean;
}

/** What Plan with AI is asked to plan: the empty cells of these days and slots. Body for POST /api/meal-plans. */
export interface MealPlanCriteria {
  /** YYYY-MM-DD */
  days: string[];
  slots: MealSlot[];
  /** Only recipes from the recipe box; otherwise Hermes may suggest new dishes too. */
  recipes_only: boolean;
  /** No recipe twice, nor one eaten in the week before. */
  avoid_repeats: boolean;
  notes: string | null;
}

/** A request sent to Hermes. Mirrors /api/meal-plans/latest. */
export interface MealPlanRequest {
  id: number;
  criteria: MealPlanCriteria;
  /** sent: Hermes is working on it. */
  status: 'sent' | 'done' | 'failed';
  /** Why it failed, or Hermes' note on its picks. */
  message: string | null;
  /** How many meals it suggested. */
  suggested: number;
  created_at: string;
  finished_at: string | null;
}

/** Body for POST /api/meals (and, any part of it, PATCH /api/meals/:id). title or recipe_id is needed. */
export interface MealInput {
  date: string;
  slot: MealSlot;
  title?: string | null;
  recipe_id?: number | null;
  notes?: string | null;
}

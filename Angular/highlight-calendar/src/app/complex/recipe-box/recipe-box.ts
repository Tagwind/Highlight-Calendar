import { Component, computed, input, model, output, signal } from '@angular/core';
import { formatMinutes } from '../recipe-detail-dialog/recipe-detail-dialog';
import { Icon } from '../../icon';
import { Recipe, RECIPE_CATEGORIES, RECIPE_CATEGORY_LABELS, RecipeCategory } from '../../models';
import { recipePicture } from '../../utils/recipe-picture';

/** A section of the recipe box to show: one of them, the recipes in none, or all. */
export type BoxSection = RecipeCategory | 'none' | 'all';

/**
 * The recipe box: a search, the section chips (breakfast, lunch, dinner, snacks, dessert, and the recipes in none),
 * and the recipes found, by section. Tapping one emits it (picked).
 *   <hl-recipe-box [recipes]="recipes()" [(section)]="section" emptyHint="No recipes yet." (picked)="show($event)" />
 * Content put inside it (e.g. the recipes waiting for review) shows between the search and the chips.
 */
@Component({
  imports: [Icon],
  selector: 'hl-recipe-box',
  styleUrl: './recipe-box.scss',
  templateUrl: './recipe-box.html',
})
export class RecipeBox {
  /** The recipe's picture: the copy kept in the database, else its web address. */
  protected readonly picture = recipePicture;
  readonly recipes = input<Recipe[]>([]);
  /** The section shown: one of them, those in none ('none'), or all of them, each under its heading. */
  readonly section = model<BoxSection>('all');
  /** What to say when the box holds no recipes at all. */
  readonly emptyHint = input('No recipes yet.');

  readonly picked = output<Recipe>();

  protected readonly search = signal('');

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

  protected recipeMeta(r: Recipe): string {
    const total = (r.prep_minutes ?? 0) + (r.cook_minutes ?? 0);
    const parts = [];
    if (total) parts.push(formatMinutes(total));
    if (r.ingredients.length) parts.push(`${r.ingredients.length} ingredients`);
    return parts.join(' · ');
  }
}

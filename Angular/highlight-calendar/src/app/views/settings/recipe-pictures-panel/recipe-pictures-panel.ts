import { Component, computed, inject, signal } from '@angular/core';
import { Toggle } from '../../../base-components';
import { RecipeSettings } from '../../../models';
import { LiveUpdatesService, MealService } from '../../../services';

/**
 * Settings › General › Recipes: whether recipe pictures are kept in the calendar's database (recipe_pictures.py on
 * the server). Kept, they are in the backups and stay when a site takes its picture down; otherwise a recipe only
 * links to its picture on the site.
 */
@Component({
  selector: 'hl-recipe-pictures-panel',
  imports: [Toggle],
  templateUrl: './recipe-pictures-panel.html',
  styleUrl: './recipe-pictures-panel.scss',
})
export class RecipePicturesPanel {
  private readonly meals = inject(MealService);

  protected readonly settings = signal<RecipeSettings | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  /** "3 pictures, 290 KB" */
  protected readonly kept = computed(() => {
    const s = this.settings();
    if (!s || !s.saved_pictures) return null;
    const count = `${s.saved_pictures} ${s.saved_pictures === 1 ? 'picture' : 'pictures'}`;
    return `${count} kept, ${size(s.saved_bytes)}`;
  });

  constructor() {
    void this.load();
    // Another screen switched it, or pictures were fetched
    inject(LiveUpdatesService).on(['recipe_pictures', 'meals'], () => void this.load());
  }

  private async load() {
    try {
      this.settings.set(await this.meals.getRecipeSettings());
      this.error.set(null);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : "Couldn't load the recipe settings");
    }
  }

  protected async setKeep(on: boolean) {
    const before = this.settings();
    if (before) this.settings.set({ ...before, keep_pictures: on });
    this.saving.set(true);
    try {
      this.settings.set(await this.meals.setKeepPictures(on));
      this.error.set(null);
    } catch (err) {
      this.settings.set(before);
      this.error.set(err instanceof Error ? err.message : 'Could not save');
    } finally {
      this.saving.set(false);
    }
  }
}

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

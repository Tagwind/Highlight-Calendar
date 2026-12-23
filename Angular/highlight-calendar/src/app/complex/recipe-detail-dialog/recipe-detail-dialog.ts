import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { Dialog } from '../../base-components';
import { Recipe, RECIPE_CATEGORY_LABELS } from '../../models';
import { ConfirmService, ListService, MealService, ToastService } from '../../services';
import { recipePicture } from '../../utils/recipe-picture';

/** "1 hr 15 min" from minutes. */
export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h ? `${h} hr` : '', m || !h ? `${m} min` : ''].filter(Boolean).join(' ');
}

/**
 * A recipe to read while cooking: its picture, details, ingredients and steps. From here it can be put on the meal
 * plan (plan), changed (edit), have its ingredients added to Groceries, or be deleted (asks first).
 *   <hl-recipe-detail-dialog [(open)]="open" [recipe]="recipe" [showLink]="onPhone" (plan)="…" (edit)="…" />
 * The web page it came from is linked only with showLink: off, the kiosk has no way into a browser.
 */
@Component({
  selector: 'hl-recipe-detail-dialog',
  imports: [Dialog],
  templateUrl: './recipe-detail-dialog.html',
  styleUrl: './recipe-detail-dialog.scss',
})
export class RecipeDetailDialog {
  /** The recipe's picture: the copy kept in the database, else its web address. */
  protected readonly picture = recipePicture;
  readonly open = model(false);
  readonly recipe = input<Recipe | null>(null);
  /** Shows the recipe's web page as a link. Off by default, so the kiosk never opens a browser. */
  readonly showLink = input(false);

  readonly plan = output<Recipe>();
  readonly edit = output<Recipe>();

  private readonly meals = inject(MealService);
  private readonly lists = inject(ListService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  protected readonly busy = signal(false);
  protected readonly imageFailed = signal(false);

  protected readonly details = computed(() => {
    const r = this.recipe();
    if (!r) return [];
    const out: string[] = [];
    if (r.category) out.push(RECIPE_CATEGORY_LABELS[r.category]);
    if (r.servings) out.push(/^\d+$/.test(r.servings) ? `Serves ${r.servings}` : r.servings);
    if (r.prep_minutes != null) out.push(`Prep ${formatMinutes(r.prep_minutes)}`);
    if (r.cook_minutes != null) out.push(`Cook ${formatMinutes(r.cook_minutes)}`);
    return out;
  });

  /** The site a recipe came from, e.g. "allrecipes.com". */
  protected readonly site = computed(() => {
    const url = this.recipe()?.source_url;
    if (!url || !this.showLink()) return null;
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return null;
    }
  });

  protected readonly from = computed(() => {
    const r = this.recipe();
    if (!r?.source_detail) return null;
    return r.source === 'email' ? `Emailed by ${r.source_detail}` : `Sent by ${r.source_detail}`;
  });

  constructor() {
    effect(() => {
      this.recipe();
      if (this.open()) untracked(() => this.imageFailed.set(false));
    });
  }

  protected onPlan() {
    const r = this.recipe();
    if (!r) return;
    this.open.set(false);
    this.plan.emit(r);
  }

  protected onEdit() {
    const r = this.recipe();
    if (!r) return;
    this.open.set(false);
    this.edit.emit(r);
  }

  /**
   * Adds the ingredients to the Groceries list. One that is already on it (not ticked off) is combined with it and the
   * amounts added up, so "1 cup milk" onto "2 cups milk" makes "3 cups milk" rather than a second line.
   */
  protected async toGroceries() {
    const r = this.recipe();
    if (!r?.ingredients.length || this.busy()) return;
    if (!this.lists.lists.hasValue() || !this.lists.lists.value().length) this.lists.lists.reload();
    const groceries =
      this.lists.lists.value().find((l) => l.standard && l.name.toLowerCase() === 'groceries') ??
      this.lists.lists.value().find((l) => l.standard);
    if (!groceries) {
      this.toast.show({ title: 'The Groceries list is still loading', description: 'Try again in a moment.' });
      return;
    }
    this.busy.set(true);
    try {
      const { added, combined } = await this.lists.addCombined(groceries, r.ingredients);
      this.toast.show({
        title: added
          ? `Added ${added} item${added === 1 ? '' : 's'} to ${groceries.name}`
          : `Updated ${groceries.name}`,
        description: combined
          ? `${combined} combined with what was already there, amounts added up.`
          : undefined,
        kind: 'success',
      });
    } catch (err) {
      this.toast.show({
        title: 'Could not add them',
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
    } finally {
      this.busy.set(false);
    }
  }

  protected async remove() {
    const r = this.recipe();
    if (!r || this.busy()) return;
    const sure = await this.confirm.ask({
      title: `Delete ${r.title}?`,
      message: 'It is taken out of the recipe box, and off the meal plan wherever it is planned.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!sure) return;
    this.busy.set(true);
    try {
      await this.meals.removeRecipe(r.id);
      this.open.set(false);
    } catch (err) {
      this.toast.show({
        title: 'Could not delete the recipe',
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
    } finally {
      this.busy.set(false);
    }
  }
}

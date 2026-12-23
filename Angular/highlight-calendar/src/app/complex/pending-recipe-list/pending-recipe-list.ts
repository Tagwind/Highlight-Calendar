import { Component, input, output } from '@angular/core';
import { Icon } from '../../icon';
import { PendingRecipe, RecipeSource } from '../../models';
import { recipePicture } from '../../utils/recipe-picture';

const SOURCE_NAMES: Partial<Record<RecipeSource, string>> = {
  url: 'From a link',
  photo: 'From a photo',
  email: 'Emailed',
  chat: 'From Hermes',
};

/** Where a recipe waiting for review came from, and whether it may be one already kept. */
export function pendingRecipeMeta(p: PendingRecipe): string {
  let origin = SOURCE_NAMES[p.source] ?? 'Added';
  if (p.source_detail) origin += ` by ${p.source_detail}`;
  return p.duplicates.length ? `${origin} · May be a duplicate` : origin;
}

/**
 * The recipes waiting for review (MealService.pending), each a row to tap to check it: its picture, name, where it
 * came from, and whether it may be a recipe already kept. Opening it is up to the screen (a recipe form with
 * [pending]): the meals screen's recipe box, and the phone's To review list, under the events.
 *   <hl-pending-recipe-list [items]="meals.pending()" (picked)="review($event)" />
 */
@Component({
  selector: 'hl-pending-recipe-list',
  imports: [Icon],
  templateUrl: './pending-recipe-list.html',
  styleUrl: './pending-recipe-list.scss',
})
export class PendingRecipeList {
  /** The recipe's picture: the copy kept in the database, else its web address. */
  protected readonly picture = recipePicture;
  readonly items = input<PendingRecipe[]>([]);
  readonly picked = output<PendingRecipe>();

  protected readonly meta = pendingRecipeMeta;
}

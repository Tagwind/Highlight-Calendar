import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { Dialog } from '../../base-components';
import { Recipe, RecipeDraft, RecipeSource } from '../../models';
import { ApiError, MealService, ToastService } from '../../services';
import { RecipeFormDialog } from '../recipe-form-dialog/recipe-form-dialog';

type Stage = 'closed' | 'link' | 'reading';

/** The first web address in some text: a share from another app often comes as "Title https://…". */
function findUrl(text: string): string | null {
  return text.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? null;
}

/**
 * Adds a recipe from a photo (a recipe card, a cookbook page, a screenshot) or a web page. What is read opens in
 * the recipe form to be checked, and saving it there adds it: nothing is saved without that. Made for the phone,
 * where the camera and copied links are to hand.
 *   <hl-recipe-import #recipes />  <hl-tile (click)="recipes.scan()" … />  <hl-tile (click)="recipes.fromLink()" … />
 */
@Component({
  selector: 'hl-recipe-import',
  imports: [Dialog, RecipeFormDialog],
  templateUrl: './recipe-import.html',
  styleUrl: './recipe-import.scss',
})
export class RecipeImport {
  /** A recipe was saved from what was read. */
  readonly saved = output<Recipe>();

  private readonly meals = inject(MealService);
  private readonly toasts = inject(ToastService);
  private readonly fileInput = viewChild.required<ElementRef<HTMLInputElement>>('file');

  protected readonly stage = signal<Stage>('closed');
  protected readonly reading = signal<'photo' | 'page'>('photo');
  protected readonly url = signal('');
  protected readonly problem = signal<string | null>(null);
  protected readonly submitted = signal(false);
  /** The clipboard can be read here (only on https or localhost). */
  protected readonly canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;

  protected readonly draft = signal<RecipeDraft | null>(null);
  protected readonly source = signal<RecipeSource>('url');
  protected readonly formOpen = signal(false);

  private request: AbortController | null = null;

  /** Asks for a photo of a recipe. Everything else follows from the one picked. */
  scan() {
    const input = this.fileInput().nativeElement;
    input.value = ''; // so picking the same photo again still counts as a change
    input.click();
  }

  /** Asks for the web address of a recipe. */
  fromLink() {
    this.url.set('');
    this.problem.set(null);
    this.submitted.set(false);
    this.stage.set('link');
  }

  protected async paste() {
    try {
      const text = await navigator.clipboard.readText();
      this.url.set(findUrl(text) ?? text.trim());
      this.problem.set(null);
    } catch {
      this.problem.set("Couldn't read what you copied. Press and hold in the box and choose Paste.");
    }
  }

  protected async readLink(event: Event) {
    event.preventDefault();
    this.submitted.set(true);
    const url = findUrl(this.url());
    if (!url) {
      this.problem.set('Paste the web address of the recipe, starting with https://');
      return;
    }
    await this.read('page', (signal) => this.meals.fromUrl(url, signal), 'url');
  }

  protected async onPicked(input: HTMLInputElement) {
    const photo = input.files?.[0];
    if (!photo) return;
    await this.read('photo', (signal) => this.meals.fromPhoto(photo, signal), 'photo');
  }

  /** Reads a recipe, then opens it in the form. On failure a link goes back to its box, with the reason. */
  private async read(
    what: 'photo' | 'page',
    reader: (signal: AbortSignal) => Promise<RecipeDraft>,
    source: RecipeSource,
  ) {
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.reading.set(what);
    this.problem.set(null);
    this.stage.set('reading');
    try {
      const draft = await reader(request.signal);
      if (request.signal.aborted) return;
      this.draft.set(draft);
      this.source.set(source);
      this.stage.set('closed');
      this.formOpen.set(true);
    } catch (err) {
      if (request.signal.aborted) return;
      const reported = err instanceof ApiError && err.reported;
      const message = err instanceof Error ? err.message : undefined;
      if (what === 'page') {
        // Back to the link, so it can be fixed or tried again
        this.stage.set('link');
        this.problem.set(reported ? null : (message ?? "Couldn't read that page."));
      } else {
        this.stage.set('closed');
        if (!reported) this.toasts.show({ title: "Couldn't read the recipe", description: message, kind: 'error' });
      }
    } finally {
      if (this.request === request) this.request = null;
    }
  }

  protected setOpen(open: boolean) {
    if (open) return;
    this.request?.abort();
    this.request = null;
    this.stage.set('closed');
  }

  protected onSaved(recipe: Recipe) {
    this.toasts.show({ title: 'Recipe saved', description: recipe.title, kind: 'success' });
    this.saved.emit(recipe);
  }
}

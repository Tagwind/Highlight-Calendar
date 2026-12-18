import { Component, ElementRef, inject, output, signal, viewChild } from '@angular/core';
import { Dialog } from '../../base-components';
import { PendingRecipe, Recipe, RecipeDraft, RecipeSource } from '../../models';
import { ApiError, CHECKED_ELSEWHERE, MealService, ToastService } from '../../services';
import { RecipeFormDialog } from '../recipe-form-dialog/recipe-form-dialog';

type Stage = 'closed' | 'link' | 'text' | 'reading';

/** What another app shared with this one (the web app manifest's share_target): any of the three may be missing. */
export interface SharedContent {
  title?: string | null;
  text?: string | null;
  url?: string | null;
}

/** The first web address in some text: a share from another app often comes as "Title https://…". */
function findUrl(text: string): string | null {
  return text.match(/https?:\/\/[^\s<>"']+/i)?.[0] ?? null;
}

/** Shorter than this, pasted text can't hold a recipe's ingredients and steps. */
const MIN_RECIPE_TEXT = 20;

/**
 * Adds a recipe from a photo (a recipe card, a cookbook page, a screenshot), a web page, or text copied from one.
 * What is read opens in the recipe form to be checked, and saving it there adds it: nothing is saved without that.
 * Made for the phone, where the camera and copied links are to hand.
 *   <hl-recipe-import #recipes />  <hl-tile (click)="recipes.scan()" … />  <hl-tile (click)="recipes.fromLink()" … />
 *
 * What is read is put on the review list straight away (MealService.addPending), so closing the form without saving
 * leaves it there to finish later, here or on the big screen; the form also says if it may be a recipe already kept.
 *
 * When the server can't read a page (the site turns it away, or there's no recipe to be found) the link dialog
 * offers the other ways in: pasting the recipe's text, copied from the page in the phone's browser, or a
 * screenshot of it.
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
  protected readonly reading = signal<'photo' | 'page' | 'text'>('photo');
  protected readonly url = signal('');
  protected readonly text = signal('');
  protected readonly problem = signal<string | null>(null);
  protected readonly submitted = signal(false);
  /** The server couldn't read the page: offer pasting its text or a screenshot instead. */
  protected readonly pageFailed = signal(false);
  /** The clipboard can be read here (only on https or localhost). */
  protected readonly canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.readText;

  protected readonly draft = signal<RecipeDraft | null>(null);
  /** What was read, on the review list (null if putting it there failed: then it is only the draft). */
  protected readonly pendingRecipe = signal<PendingRecipe | null>(null);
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
    this.text.set('');
    this.reset();
    this.stage.set('link');
  }

  /**
   * Reads what another app shared: a page's address is read straight away (falling back as a pasted link does);
   * text without one opens ready to be read as the recipe's text.
   */
  fromShare(shared: SharedContent) {
    const text = (shared.text ?? '').trim();
    const url = findUrl(shared.url ?? '') ?? findUrl(text);
    this.reset();
    if (url) {
      this.url.set(url);
      this.text.set('');
      void this.readPage(url);
    } else if (text) {
      const title = (shared.title ?? '').trim();
      this.url.set('');
      this.text.set(title && !text.startsWith(title) ? `${title}\n${text}` : text);
      this.stage.set('text');
    }
  }

  /** From the link dialog, after the page couldn't be read: the recipe's text, copied from the page, instead. */
  protected pasteText() {
    this.reset();
    this.stage.set('text');
  }

  /** From the link dialog, after the page couldn't be read: a screenshot of the recipe instead. */
  protected scanScreenshot() {
    this.stage.set('closed');
    this.scan();
  }

  protected async paste(into: 'url' | 'text') {
    try {
      const copied = await navigator.clipboard.readText();
      if (into === 'url') this.url.set(findUrl(copied) ?? copied.trim());
      else this.text.set(copied.trim());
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
      this.pageFailed.set(false);
      this.problem.set('Paste the web address of the recipe, starting with https://');
      return;
    }
    await this.readPage(url);
  }

  protected async readText(event: Event) {
    event.preventDefault();
    this.submitted.set(true);
    const text = this.text().trim();
    if (text.length < MIN_RECIPE_TEXT) {
      this.problem.set('Paste the recipe: its ingredients and its steps.');
      return;
    }
    const url = findUrl(this.url());
    await this.read('text', (signal) => this.meals.fromText(text, url, signal), url ? 'url' : 'manual');
  }

  protected async onPicked(input: HTMLInputElement) {
    const photo = input.files?.[0];
    if (!photo) return;
    await this.read('photo', (signal) => this.meals.fromPhoto(photo, signal), 'photo');
  }

  private readPage(url: string) {
    return this.read('page', (signal) => this.meals.fromUrl(url, signal), 'url');
  }

  private reset() {
    this.problem.set(null);
    this.submitted.set(false);
    this.pageFailed.set(false);
  }

  /**
   * Opens a recipe already waiting for review (the phone's To review list) in the form, as the server has it now.
   * Resolves to false, having said so, when it was checked on another screen meanwhile.
   */
  async review(waiting: PendingRecipe): Promise<boolean> {
    const pending = await this.meals.latestPending(waiting.id);
    if (!pending) {
      this.toasts.show(CHECKED_ELSEWHERE);
      return false;
    }
    this.request?.abort();
    this.request = null;
    this.reset();
    this.stage.set('closed');
    this.pendingRecipe.set(pending);
    this.draft.set(pending.recipe);
    this.source.set(pending.source);
    this.formOpen.set(true);
    return true;
  }

  /** Reads a recipe, then opens it in the form. On failure a link or text goes back to its box, with the reason. */
  private async read(
    what: 'photo' | 'page' | 'text',
    reader: (signal: AbortSignal) => Promise<RecipeDraft>,
    source: RecipeSource,
  ) {
    this.request?.abort();
    const request = (this.request = new AbortController());
    this.reading.set(what);
    this.problem.set(null);
    this.pageFailed.set(false);
    this.stage.set('reading');
    try {
      const draft = await reader(request.signal);
      if (request.signal.aborted) return;
      let pending: PendingRecipe | null = null;
      try {
        pending = await this.meals.addPending(draft, source);
      } catch {
        // Not kept for later (the failure is reported): it can still be checked and saved now
      }
      if (request.signal.aborted) return;
      this.pendingRecipe.set(pending);
      this.draft.set(draft);
      this.source.set(source);
      this.stage.set('closed');
      this.formOpen.set(true);
    } catch (err) {
      if (request.signal.aborted) return;
      const reported = err instanceof ApiError && err.reported;
      const message = err instanceof Error ? err.message : undefined;
      if (what === 'photo') {
        this.stage.set('closed');
        if (!reported) this.toasts.show({ title: "Couldn't read the recipe", description: message, kind: 'error' });
        return;
      }
      // Back to the box, so it can be fixed or tried again
      this.stage.set(what === 'page' ? 'link' : 'text');
      this.problem.set(reported ? null : (message ?? "Couldn't read the recipe."));
      // 422: the page was reached but not read (turned away, or no recipe found), which the other ways may get round
      this.pageFailed.set(what === 'page' && err instanceof ApiError && err.status === 422);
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

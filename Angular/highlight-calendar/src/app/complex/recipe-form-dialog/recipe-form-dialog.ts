import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { DatePicker, DatePickerValue, Dialog, DropDown, DropDownOption } from '../../base-components';
import { isPhoneSized } from '../../device';
import {
  MEAL_SLOT_LABELS,
  MEAL_SLOTS,
  MealSlot,
  PendingRecipe,
  Recipe,
  RECIPE_CATEGORIES,
  RECIPE_CATEGORY_LABELS,
  RecipeCategory,
  RecipeDraft,
  RecipeDuplicate,
  RecipeSource,
} from '../../models';
import { CHECKED_ELSEWHERE, isCheckedElsewhere, MealService, SetupService, ToastService } from '../../services';
import { toISO } from '../../utils/date-utils';
import { recipePicture } from '../../utils/recipe-picture';

/** Lines of a text box, tidied, blank ones dropped. */
const lines = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** A whole number of minutes from a box, null when empty, NaN when it isn't one. */
const minutes = (text: string) => (text.trim() ? (/^\d{1,5}$/.test(text.trim()) ? Number(text) : NaN) : null);

/**
 * Dialog for a recipe: typing one in, changing one, or checking one read from a web page or a photo before it is
 * saved. A new recipe can be put on the meal plan as it is saved.
 *   new:      <hl-recipe-form-dialog [(open)]="open" />
 *   imported: <hl-recipe-form-dialog [(open)]="open" [draft]="draft" source="url" />
 *   review:   <hl-recipe-form-dialog [(open)]="open" [pending]="pending" />
 *   edit:     <hl-recipe-form-dialog [(open)]="open" [recipe]="recipe" />
 *
 * A recipe waiting for review ([pending]) says which recipes it may duplicate, and can be discarded. Saving it adds
 * it to the recipe box and takes it off the review list; closing the form leaves it there, with the changes made so
 * far, to be finished later on any screen.
 */
@Component({
  selector: 'hl-recipe-form-dialog',
  imports: [DatePicker, Dialog, DropDown],
  templateUrl: './recipe-form-dialog.html',
  styleUrl: './recipe-form-dialog.scss',
})
export class RecipeFormDialog {
  readonly open = model(false);
  /** The recipe being changed; null for a new one. */
  readonly recipe = input<Recipe | null>(null);
  /** For a new recipe: what to start with, e.g. what was read from a web page. */
  readonly draft = input<RecipeDraft | null>(null);
  /** For a new recipe: where it came from. */
  readonly source = input<RecipeSource>('manual');
  /** A recipe waiting for review, to check: in place of draft and source. */
  readonly pending = input<PendingRecipe | null>(null);

  readonly saved = output<Recipe>();

  private readonly meals = inject(MealService);
  private readonly toast = inject(ToastService);
  private readonly setup = inject(SetupService);

  protected readonly slots = MEAL_SLOTS;
  protected readonly slotLabels = MEAL_SLOT_LABELS;
  protected readonly categories = RECIPE_CATEGORIES;
  protected readonly categoryLabels = RECIPE_CATEGORY_LABELS;
  /** On a phone the section is a drop-down: the row of five buttons takes two lines there. */
  protected readonly phone = isPhoneSized();
  protected readonly categoryOptions: DropDownOption[] = [
    { value: '', label: 'No section' },
    ...RECIPE_CATEGORIES.map((c) => ({ value: c, label: RECIPE_CATEGORY_LABELS[c] })),
  ];

  protected readonly title = signal('');
  protected readonly category = signal<RecipeCategory | null>(null);
  protected readonly servings = signal('');
  protected readonly prep = signal('');
  protected readonly cook = signal('');
  protected readonly ingredients = signal('');
  protected readonly steps = signal('');
  protected readonly description = signal('');
  protected readonly notes = signal('');
  protected readonly sourceUrl = signal('');
  protected readonly imageUrl = signal<string | null>(null);
  /** The picture kept in the database, shown in place of imageUrl (utils/recipe-picture.ts). */
  protected readonly imageId = signal<number | null>(null);
  /** The kept picture wouldn't load: hidden, but kept (it isn't the site's to lose). */
  protected readonly keptImageFailed = signal(false);
  /** A photo can be added everywhere but on the wall display, which has no camera or photos to pick from. */
  protected readonly canAddPhoto = computed(() => !this.setup.status()?.wall_display);
  /**
   * "Paste photo" reads the clipboard itself, which browsers only allow on https and localhost. Ctrl+V works on
   * every address (onPaste), so a computer is told about that instead.
   */
  protected readonly canReadClipboard = typeof navigator !== 'undefined' && !!navigator.clipboard?.read;
  protected readonly onComputer = !isPhoneSized();
  protected readonly addingPhoto = signal(false);
  protected readonly photoError = signal<string | null>(null);
  protected readonly picture = computed(() =>
    this.keptImageFailed() ? null : recipePicture({ image_id: this.imageId(), image_url: this.imageUrl() }),
  );
  /** For a new recipe: the day to put it on the plan (null: not now), and the slot. */
  protected readonly planDay = signal<Date | null>(null);
  protected readonly planSlot = signal<MealSlot>('dinner');

  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly editing = computed(() => this.recipe() !== null);
  protected readonly imported = computed(() => !this.editing() && (!!this.pending() || this.source() !== 'manual'));
  /** Recipes this one may be: kept already, or waiting for review too. */
  protected readonly duplicates = computed<RecipeDuplicate[]>(() =>
    this.editing() ? [] : (this.pending()?.duplicates ?? []),
  );
  protected readonly duplicateReasons: Record<RecipeDuplicate['reason'], string> = {
    url: 'the same web page',
    name: 'the same name',
    ingredients: 'the same ingredients',
  };

  /**
   * How the form was last closed: saved, discarded, or found to be already checked on another screen; anything
   * else (closed) keeps a pending recipe for later.
   */
  private outcome: 'saved' | 'discarded' | 'gone' | null = null;
  /** The recipe as the form was opened with it, to tell whether anything was changed before closing it. */
  private opened = '';
  protected readonly titleError = computed(() => this.submitted() && !this.title().trim());
  protected readonly timeError = computed(
    () => this.submitted() && (Number.isNaN(minutes(this.prep())) || Number.isNaN(minutes(this.cook()))),
  );
  protected readonly urlError = computed(() => {
    const url = this.sourceUrl().trim();
    return this.submitted() && !!url && !/^https?:\/\//i.test(url);
  });

  constructor() {
    let wasOpen = false;
    effect(() => {
      const open = this.open();
      untracked(() => {
        if (open && !wasOpen) this.reset();
        if (!open && wasOpen) this.onClosed();
        wasOpen = open;
      });
    });
  }

  private reset() {
    const r: RecipeDraft | null = this.recipe() ?? this.pending()?.recipe ?? this.draft();
    this.title.set(r?.title ?? '');
    this.category.set(r?.category ?? null);
    this.servings.set(r?.servings ?? '');
    this.prep.set(r?.prep_minutes != null ? String(r.prep_minutes) : '');
    this.cook.set(r?.cook_minutes != null ? String(r.cook_minutes) : '');
    this.ingredients.set((r?.ingredients ?? []).join('\n'));
    this.steps.set((r?.steps ?? []).join('\n'));
    this.description.set(r?.description ?? '');
    this.notes.set(r?.notes ?? '');
    this.sourceUrl.set(r?.source_url ?? '');
    this.imageUrl.set(r?.image_url ?? null);
    this.imageId.set(r?.image_id ?? null);
    this.keptImageFailed.set(false);
    this.addingPhoto.set(false);
    this.photoError.set(null);
    this.planDay.set(null);
    this.planSlot.set(this.slotFor(r?.category ?? null));
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
    this.outcome = null;
    this.opened = JSON.stringify(this.currentDraft());
  }

  /** The recipe as it stands in the form, kept as it is (nothing checked): for one closed before it is saved. */
  private currentDraft(): RecipeDraft {
    const whole = (text: string) => {
      const m = minutes(text);
      return m === null || Number.isNaN(m) ? null : m;
    };
    return {
      title: this.title().trim() || null,
      description: this.description().trim() || null,
      ingredients: lines(this.ingredients()),
      steps: lines(this.steps()),
      category: this.category(),
      servings: this.servings().trim() || null,
      prep_minutes: whole(this.prep()),
      cook_minutes: whole(this.cook()),
      image_url: this.imageUrl(),
      image_id: this.imageId(),
      source_url: this.sourceUrl().trim() || null,
      notes: this.notes().trim() || null,
    };
  }

  /** Closed without saving or discarding: a recipe waiting for review stays waiting, with the changes made to it. */
  private async onClosed() {
    const pending = this.pending();
    if (!pending || this.outcome) return;
    const draft = this.currentDraft();
    if (JSON.stringify(draft) !== this.opened) {
      try {
        await this.meals.updatePending(pending.id, draft);
      } catch (err) {
        if (isCheckedElsewhere(err)) {
          this.toast.show(CHECKED_ELSEWHERE);
          return;
        }
        this.toast.show({
          title: "Couldn't keep your changes",
          description: 'The recipe as read is still waiting.',
          kind: 'error',
        });
        return;
      }
    }
    this.toast.show({ title: 'Saved for later', description: 'Find it under To review in the recipe box.' });
  }

  protected async discard() {
    const pending = this.pending();
    if (!pending || this.saving()) return;
    this.saving.set(true);
    try {
      await this.meals.discardPending(pending.id);
      this.outcome = 'discarded';
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : "The recipe couldn't be discarded.");
    } finally {
      this.saving.set(false);
    }
  }

  /** The meal slot a recipe in this section is planned for: its own, or dinner (desserts, and none). */
  private slotFor(category: RecipeCategory | null): MealSlot {
    return MEAL_SLOTS.find((s) => s === category) ?? 'dinner';
  }

  /** Picks a section, or takes the recipe out of it when it is picked again. */
  protected toggleCategory(category: RecipeCategory) {
    this.setCategory(this.category() === category ? null : category);
  }

  /** From the drop-down: a section, or '' for none. */
  protected onCategoryPicked(value: string | string[] | null) {
    const picked = RECIPE_CATEGORIES.find((c) => c === value) ?? null;
    this.setCategory(picked);
  }

  private setCategory(category: RecipeCategory | null) {
    this.category.set(category);
    if (!this.planDay()) this.planSlot.set(this.slotFor(category));
  }

  protected onPlanDay(value: DatePickerValue) {
    this.planDay.set(value instanceof Date ? value : null);
  }

  /** A picture that won't load (moved, or the site won't share it) is left out rather than shown broken. */
  /** A photo picked or taken (a phone offers the camera or its photos): kept on the server, saved with the recipe. */
  protected async onPhoto(input: HTMLInputElement) {
    const file = input.files?.[0];
    input.value = ''; // so picking the same file again still counts
    if (file) await this.addPhoto(file);
  }

  /**
   * Ctrl+V anywhere in the form with a picture copied (from a web page, a screenshot, a file). Text pasted into a
   * box is left alone: a picture is only taken from the clipboard when it holds no text, or the paste isn't into a
   * box.
   */
  protected onPaste(event: ClipboardEvent) {
    if (!this.canAddPhoto() || this.saving() || this.addingPhoto() || !event.clipboardData) return;
    const image = [...event.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (!image) return;
    const target = event.target as HTMLElement | null;
    const intoBox = !!target?.closest('input, textarea, [contenteditable="true"]');
    if (intoBox && event.clipboardData.getData('text/plain')) return;
    event.preventDefault();
    void this.addPhoto(image);
  }

  /** "Paste photo": the picture on the clipboard (https and localhost only, see canReadClipboard). */
  protected async pastePhoto() {
    this.photoError.set(null);
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) {
          await this.addPhoto(await item.getType(type));
          return;
        }
      }
      this.photoError.set('There is no picture copied. Copy one first, then paste it.');
    } catch {
      this.photoError.set("Couldn't read what you copied. Copy the picture again, then paste it.");
    }
  }

  private async addPhoto(file: Blob) {
    this.addingPhoto.set(true);
    this.photoError.set(null);
    try {
      this.imageId.set(await this.meals.addRecipePhoto(file));
      this.keptImageFailed.set(false);
    } catch (err) {
      this.photoError.set(err instanceof Error ? err.message : "Couldn't add the photo");
    } finally {
      this.addingPhoto.set(false);
    }
  }

  /** No picture at all: the kept one and the website's (otherwise the website's would come back). */
  protected removePhoto() {
    this.imageId.set(null);
    this.imageUrl.set(null);
    this.keptImageFailed.set(false);
    this.photoError.set(null);
  }

  protected onImageError() {
    if (this.imageId()) this.keptImageFailed.set(true);
    else this.imageUrl.set(null);
  }

  protected async onSubmit(event: Event, titleInput: HTMLInputElement) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problem.set(null);
    if (this.titleError()) {
      titleInput.focus();
      return;
    }
    if (this.timeError() || this.urlError()) return;
    const input = {
      title: this.title().trim(),
      category: this.category(),
      servings: this.servings().trim() || null,
      prep_minutes: minutes(this.prep()),
      cook_minutes: minutes(this.cook()),
      ingredients: lines(this.ingredients()),
      steps: lines(this.steps()),
      description: this.description().trim() || null,
      notes: this.notes().trim() || null,
      source_url: this.sourceUrl().trim() || null,
      image_url: this.imageUrl(),
      image_id: this.imageId(),
    };
    this.saving.set(true);
    try {
      const existing = this.recipe();
      const pending = this.pending();
      const recipe = existing
        ? await this.meals.updateRecipe(existing.id, input)
        : pending
          ? await this.meals.addRecipe({
              ...input,
              source: pending.source,
              source_detail: pending.source_detail,
              pending_id: pending.id,
            })
          : await this.meals.addRecipe({ ...input, source: this.source() });
      this.outcome = 'saved';
      const day = this.planDay();
      if (!existing && day) {
        try {
          await this.meals.addMeal({ date: toISO(day), slot: this.planSlot(), recipe_id: recipe.id });
        } catch (err) {
          // The recipe is saved; only planning it failed. Close anyway (saving again would make a second copy).
          this.toast.show({
            title: 'Recipe saved, but not put on the plan',
            description: err instanceof Error ? err.message : undefined,
            kind: 'error',
          });
        }
      }
      this.saved.emit(recipe);
      this.open.set(false);
    } catch (err) {
      // Saved or discarded on another screen while open here: nothing was added, and there is nothing to save
      if (this.pending() && !this.recipe() && isCheckedElsewhere(err)) {
        this.outcome = 'gone';
        this.toast.show(CHECKED_ELSEWHERE);
        this.open.set(false);
        return;
      }
      this.problem.set(err instanceof Error ? err.message : 'The recipe could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }
}

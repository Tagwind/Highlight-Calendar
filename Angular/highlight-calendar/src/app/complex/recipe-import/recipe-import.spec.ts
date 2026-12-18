import { Component, input, model, output, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingRecipe, Recipe, RecipeDraft, RecipeSource } from '../../models';
import { ApiError, IconService, MealService } from '../../services';
import { RecipeFormDialog } from '../recipe-form-dialog/recipe-form-dialog';
import { RecipeImport } from './recipe-import';

/** Stands in for the recipe form, which loads the recipe box as soon as it is shown. */
@Component({ selector: 'hl-recipe-form-dialog', template: '' })
class FakeRecipeForm {
  readonly open = model(false);
  readonly draft = input<RecipeDraft | null>(null);
  readonly source = input<RecipeSource>('manual');
  readonly pending = input<PendingRecipe | null>(null);
  readonly saved = output<Recipe>();
}

const draft: RecipeDraft = {
  title: 'Lemon bars',
  description: null,
  ingredients: ['3 lemons'],
  steps: ['Bake.'],
  category: null,
  servings: null,
  prep_minutes: null,
  cook_minutes: null,
  image_url: null,
  source_url: null,
  notes: null,
};

/** The component's protected parts, reached through a loose view for the test. */
interface Inside {
  stage: () => string;
  pageFailed: () => boolean;
  formOpen: () => boolean;
  source: () => RecipeSource;
  text: { set(value: string): void; (): string };
  pasteText(): void;
  readText(event: Event): Promise<void>;
}

describe('RecipeImport', () => {
  let fixture: ComponentFixture<RecipeImport>;
  let component: RecipeImport;
  let inside: Inside;
  let pageAnswer: () => Promise<RecipeDraft>;
  const calls: unknown[][] = [];
  /** What was put on the review list: [title, source]. */
  const kept: unknown[][] = [];

  const settle = async () => {
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const shown = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(async () => {
    calls.length = 0;
    kept.length = 0;
    pageAnswer = async () => draft;
    await TestBed.configureTestingModule({
      imports: [RecipeImport],
      providers: [
        // The real one fetches icons/*.svg, which there is no server for in a test
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: MealService,
          useValue: {
            fromUrl: (url: string) => {
              calls.push(['fromUrl', url]);
              return pageAnswer();
            },
            fromText: async (text: string, url: string | null) => {
              calls.push(['fromText', text, url]);
              return draft;
            },
            addPending: async (recipe: RecipeDraft, source: RecipeSource) => {
              kept.push([recipe.title, source]);
              return { id: 7, recipe, source, source_detail: null, created_at: '', updated_at: '', duplicates: [] };
            },
          },
        },
      ],
    })
      .overrideComponent(RecipeImport, { remove: { imports: [RecipeFormDialog] }, add: { imports: [FakeRecipeForm] } })
      .compileComponents();
    fixture = TestBed.createComponent(RecipeImport);
    component = fixture.componentInstance;
    inside = component as unknown as Inside;
    await settle();
  });

  afterEach(() => fixture.destroy());

  it('reads a shared page straight away, finding its address in the shared text', async () => {
    component.fromShare({ title: 'Lemon bars', text: 'Try these https://example.com/bars', url: null });
    await settle();
    expect(calls).toEqual([['fromUrl', 'https://example.com/bars']]);
    expect(inside.formOpen()).toBe(true);
    expect(inside.source()).toBe('url');
    // On the review list before the form opens, so closing it doesn't lose it
    expect(kept).toEqual([['Lemon bars', 'url']]);
    expect((component as unknown as { pendingRecipe: () => PendingRecipe | null }).pendingRecipe()?.id).toBe(7);
  });

  it('opens shared text without an address ready to be read as the recipe', async () => {
    component.fromShare({ title: 'Lemon bars', text: '3 lemons. Bake.' });
    await settle();
    expect(calls).toEqual([]);
    expect(inside.stage()).toBe('text');
    expect(inside.text()).toBe('Lemon bars\n3 lemons. Bake.');
  });

  it('offers pasting the text or a screenshot when the site turns the app away, and keeps the link', async () => {
    pageAnswer = async () => {
      throw new ApiError("The site wouldn't let the app read that page.", 422, false);
    };
    component.fromShare({ url: 'https://example.com/bars' });
    await settle();
    expect(inside.stage()).toBe('link');
    expect(inside.pageFailed()).toBe(true);
    expect(shown()).toContain("wouldn't let the app");
    expect(shown()).toContain("Paste the recipe's text");
    expect(shown()).toContain('Scan a screenshot');

    inside.pasteText();
    inside.text.set('Lemon bars: 3 lemons, then bake them.');
    await inside.readText(new Event('submit'));
    await settle();
    expect(calls.at(-1)).toEqual(['fromText', 'Lemon bars: 3 lemons, then bake them.', 'https://example.com/bars']);
    expect(inside.formOpen()).toBe(true);
    expect(inside.source()).toBe('url');
  });

  it("doesn't offer the other ways when the AI itself failed (they would fail the same way)", async () => {
    pageAnswer = async () => {
      throw new ApiError('The AI took too long', 500, true);
    };
    component.fromShare({ url: 'https://example.com/bars' });
    await settle();
    expect(inside.stage()).toBe('link');
    expect(inside.pageFailed()).toBe(false);
  });

  it('asks for more than a few words of pasted text', async () => {
    component.fromShare({ text: 'bars' });
    await settle();
    await inside.readText(new Event('submit'));
    await settle();
    expect(calls).toEqual([]);
    expect(shown()).toContain('its ingredients and its steps');
  });
});

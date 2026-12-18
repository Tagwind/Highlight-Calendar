import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingRecipe, RecipeDraft, RecipeInput } from '../../models';
import { ApiError, IconService, MealService, ToastService } from '../../services';
import { RecipeFormDialog } from './recipe-form-dialog';

const draft: RecipeDraft = {
  title: 'Best chili',
  description: null,
  ingredients: ['1 lb beef'],
  steps: ['Brown it.'],
  category: 'dinner',
  servings: null,
  prep_minutes: null,
  cook_minutes: null,
  image_url: null,
  source_url: 'https://example.com/chili',
  notes: null,
};

const waiting = (changes: Partial<PendingRecipe> = {}): PendingRecipe => ({
  id: 7,
  recipe: draft,
  source: 'url',
  source_detail: null,
  created_at: '',
  updated_at: '',
  duplicates: [],
  ...changes,
});

/** The form's protected parts, reached through a loose view for the test. */
interface Inside {
  title: { set(value: string): void };
  discard(): Promise<void>;
  onSubmit(event: Event, titleInput: HTMLInputElement): Promise<void>;
}

describe('RecipeFormDialog reviewing a recipe that waits for review', () => {
  let fixture: ComponentFixture<RecipeFormDialog>;
  let form: RecipeFormDialog;
  let inside: Inside;
  /** Toasts shown, by title. */
  let toasts: string[];
  /** The recipe was saved or discarded on another screen: the server answers 404. */
  let gone: boolean;
  let calls: unknown[][];

  const settle = async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };
  const shown = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');
  const open = async (pending: PendingRecipe) => {
    fixture.componentRef.setInput('pending', pending);
    form.open.set(true);
    await settle();
  };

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
    calls = [];
    toasts = [];
    gone = false;
    await TestBed.configureTestingModule({
      imports: [RecipeFormDialog],
      providers: [
        // The real one fetches icons/*.svg, which there is no server for in a test
        { provide: IconService, useValue: { icons: signal({}) } },
        { provide: ToastService, useValue: { show: (t: { title: string }) => toasts.push(t.title) } },
        {
          provide: MealService,
          useValue: {
            addRecipe: async (input: RecipeInput) => {
              calls.push(['addRecipe', input.title, input.pending_id, input.source]);
              if (gone) throw new ApiError('That recipe was already saved or discarded', 404, false);
              return { ...input, id: 1 };
            },
            updatePending: async (id: number, recipe: RecipeDraft) => {
              calls.push(['updatePending', id, recipe.title]);
              if (gone) throw new ApiError('That recipe is no longer waiting to be checked', 404, false);
              return waiting({ recipe });
            },
            discardPending: async (id: number) => {
              calls.push(['discardPending', id]);
            },
          },
        },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RecipeFormDialog);
    form = fixture.componentInstance;
    inside = form as unknown as Inside;
    await settle();
  });

  afterEach(() => fixture.destroy());

  it('says which recipes it may duplicate, and why', async () => {
    await open(
      waiting({
        duplicates: [
          { kind: 'recipe', id: 3, title: 'Best Chili & Beans', reason: 'url' },
          { kind: 'pending', id: 9, title: 'Chili', reason: 'name' },
        ],
      }),
    );
    expect(shown()).toContain('You may already have this');
    expect(shown()).toContain('Best Chili & Beans: the same web page');
    expect(shown()).toContain('Chili: the same name, also waiting for review');
  });

  it('keeps it waiting, with the changes made, when closed without saving', async () => {
    await open(waiting());
    inside.title.set('Best chili ever');
    form.open.set(false);
    await settle();
    expect(calls).toEqual([['updatePending', 7, 'Best chili ever']]);
  });

  it("doesn't save it again when closed unchanged (it is still waiting as it was)", async () => {
    await open(waiting());
    form.open.set(false);
    await settle();
    expect(calls).toEqual([]);
  });

  it('adds it to the recipe box, taking it off the review list, when saved', async () => {
    await open(waiting());
    await inside.onSubmit(new Event('submit'), document.createElement('input'));
    await settle();
    expect(calls).toEqual([['addRecipe', 'Best chili', 7, 'url']]);
    expect(form.open()).toBe(false);
  });

  it('deletes it when discarded, without keeping it for later', async () => {
    await open(waiting());
    await inside.discard();
    await settle();
    expect(calls).toEqual([['discardPending', 7]]);
    expect(form.open()).toBe(false);
  });

  it('closes, saying so, when it was already saved or discarded on another screen', async () => {
    await open(waiting());
    gone = true;
    await inside.onSubmit(new Event('submit'), document.createElement('input'));
    await settle();
    expect(form.open()).toBe(false); // not left open on an error it can't get past
    expect(toasts).toEqual(['Already checked on another screen']);
  });

  it("doesn't say changes were lost when closed after it was checked on another screen", async () => {
    await open(waiting());
    inside.title.set('Best chili ever');
    gone = true;
    form.open.set(false);
    await settle();
    expect(toasts).toEqual(['Already checked on another screen']);
  });
});

import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingRecipe, Recipe, RecipeCategory } from '../../models';
import { MealService } from '../../services';
import { weekRange } from '../../utils/date-utils';
import { Meals } from './meals';

describe('Meals', () => {
  let component: Meals;
  let fixture: ComponentFixture<Meals>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Meals],
    }).compileComponents();

    fixture = TestBed.createComponent(Meals);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('Meals recipe box', () => {
  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  const recipe = (id: number, title: string, category: RecipeCategory | null): Recipe => ({
    id,
    title,
    category,
    description: null,
    ingredients: [],
    steps: [],
    servings: null,
    prep_minutes: null,
    cook_minutes: null,
    image_url: null,
    source_url: null,
    notes: null,
    source: 'manual',
    source_detail: null,
    created_at: '',
    updated_at: '',
  });

  /** The screen's protected parts, reached through a loose view for the test. */
  interface Box {
    reviewing(): PendingRecipe | null;
    recipeFormOpen(): boolean;
    boxOpen(): boolean;
  }
  let box: Box;
  let refreshes: number;
  const recipes = signal<Recipe[]>([]);
  const pending = signal<PendingRecipe[]>([]);
  const reviewRequest = signal<{ pendingId: number | null } | null>(null);

  beforeEach(async () => {
    refreshes = 0;
    recipes.set([
      recipe(1, 'Apple pie', 'dessert'),
      recipe(2, 'Pancakes', 'breakfast'),
      recipe(3, 'Chili', 'dinner'),
      recipe(4, 'Mystery stew', null),
      recipe(5, 'Waffles', 'breakfast'),
    ]);
    await TestBed.configureTestingModule({
      imports: [Meals],
      providers: [
        {
          provide: MealService,
          useValue: {
            weekStart: signal(weekRange(new Date()).start),
            meals: signal([]),
            recipes,
            pending,
            reviewRequest,
            pendingSettled: signal(true),
            loadingWeek: signal(false),
            refresh: () => refreshes++,
            planning: signal(false),
            checkPlan: async () => null,
            // The server's list is the one here: what isn't in it was checked on another screen
            latestPending: async (id: number) => pending().find((p) => p.id === id) ?? null,
          },
        },
      ],
    }).compileComponents();
    box = TestBed.createComponent(Meals).componentInstance as unknown as Box;
  });

  it("opens the recipe the review notification names, or the recipe box when it isn't waiting any more", async () => {
    const lemon: PendingRecipe = {
      id: 7,
      recipe: { ...recipe(0, 'Lemon bars', 'dessert') },
      source: 'photo',
      source_detail: null,
      created_at: '',
      updated_at: '',
      duplicates: [],
    };
    pending.set([lemon]);
    reviewRequest.set({ pendingId: 7 });
    TestBed.tick();
    await new Promise((r) => setTimeout(r));
    expect(box.reviewing()?.id).toBe(7);
    expect(box.recipeFormOpen()).toBe(true);
    expect(reviewRequest()).toBeNull();

    reviewRequest.set({ pendingId: 99 }); // checked on another screen meanwhile
    TestBed.tick();
    await new Promise((r) => setTimeout(r));
    expect(box.boxOpen()).toBe(true);
    expect(reviewRequest()).toBeNull();
  });

  it('loads again when shown, and when looked at again, for what was added on another screen', () => {
    expect(refreshes).toBe(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refreshes).toBe(2);
  });
});

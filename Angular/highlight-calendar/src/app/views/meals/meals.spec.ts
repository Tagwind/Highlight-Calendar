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

describe('Meals recipe box sections', () => {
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

  /** The box's protected parts, reached through a loose view for the test. */
  interface Box {
    section: { set(value: string): void };
    search: { set(value: string): void };
    sectionChips(): { key: string; count: number }[];
    boxGroups(): { headings: boolean; empty: boolean; groups: { key: string; recipes: Recipe[] }[] };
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

  const groups = () => box.boxGroups().groups.map((g) => [g.key, g.recipes.map((r) => r.title)]);

  it('lists every recipe under its section, in the sections order, the unsorted last', () => {
    expect(box.boxGroups().headings).toBe(true);
    expect(groups()).toEqual([
      ['breakfast', ['Pancakes', 'Waffles']],
      ['dinner', ['Chili']],
      ['dessert', ['Apple pie']],
      ['none', ['Mystery stew']],
    ]);
  });

  it('counts each section, offering Unsorted only while some recipe is in none', () => {
    const counts = () => Object.fromEntries(box.sectionChips().map((c) => [c.key, c.count]));
    expect(counts()).toEqual({ all: 5, breakfast: 2, lunch: 0, dinner: 1, snack: 0, dessert: 1, none: 1 });
    recipes.update((list) => list.filter((r) => r.category));
    expect(box.sectionChips().some((c) => c.key === 'none')).toBe(false);
  });

  it('loads again when shown, and when looked at again, for what was added on another screen', () => {
    expect(refreshes).toBe(1);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(refreshes).toBe(2);
  });

  it('shows one section without headings, and searches within it', () => {
    box.section.set('breakfast');
    expect(box.boxGroups().headings).toBe(false);
    expect(groups()).toEqual([['breakfast', ['Pancakes', 'Waffles']]]);
    box.search.set('waff');
    expect(groups()).toEqual([['breakfast', ['Waffles']]]);
    box.section.set('lunch');
    expect(box.boxGroups().empty).toBe(true);
  });
});

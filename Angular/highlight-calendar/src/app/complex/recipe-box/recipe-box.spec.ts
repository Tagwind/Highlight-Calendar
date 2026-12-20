import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { Recipe, RecipeCategory } from '../../models';
import { IconService } from '../../services';
import { RecipeBox } from './recipe-box';

describe('RecipeBox', () => {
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
  }
  let fixture: ComponentFixture<RecipeBox>;
  let box: Box;
  const recipes = [
    recipe(1, 'Apple pie', 'dessert'),
    recipe(2, 'Pancakes', 'breakfast'),
    recipe(3, 'Chili', 'dinner'),
    recipe(4, 'Mystery stew', null),
    recipe(5, 'Waffles', 'breakfast'),
  ];

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RecipeBox],
      providers: [{ provide: IconService, useValue: { icons: signal({}) } }],
    }).compileComponents();
    fixture = TestBed.createComponent(RecipeBox);
    fixture.componentRef.setInput('recipes', recipes);
    box = fixture.componentInstance as unknown as Box;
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
    fixture.componentRef.setInput(
      'recipes',
      recipes.filter((r) => r.category),
    );
    expect(box.sectionChips().some((c) => c.key === 'none')).toBe(false);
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

  it('emits the recipe tapped', async () => {
    const picked: Recipe[] = [];
    fixture.componentInstance.picked.subscribe((r) => picked.push(r));
    await fixture.whenStable();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.recipe')!.click();
    expect(picked.map((r) => r.title)).toEqual(['Pancakes']);
  });

  it('says what it is given when it holds no recipes', async () => {
    fixture.componentRef.setInput('recipes', []);
    fixture.componentRef.setInput('emptyHint', 'Nothing here yet.');
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).querySelector('.box__empty')!.textContent!.trim()).toBe(
      'Nothing here yet.',
    );
  });
});

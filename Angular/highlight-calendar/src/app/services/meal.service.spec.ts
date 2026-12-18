import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Recipe } from '../models';
import { ApiClient, ApiError } from './api-client';
import { MealService } from './meal.service';

describe('MealService', () => {
  /** What the fake server answers GET /api/recipes with next: a list, or a failure. */
  let next: Recipe[] | ApiError;
  let service: MealService;

  const recipe = (id: number, title: string): Recipe => ({
    id,
    title,
    category: null,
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
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      TestBed.inject(ApplicationRef).tick();
      await new Promise((r) => setTimeout(r));
    }
  };
  const titles = () => service.recipes().map((r) => r.title);

  beforeEach(() => {
    next = [recipe(1, 'Chili')];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiClient,
          useValue: {
            get: async (url: string) => {
              if (!url.startsWith('/api/recipes')) return [];
              if (next instanceof ApiError) throw next;
              return next;
            },
          },
        },
      ],
    });
    service = TestBed.inject(MealService);
  });

  it('picks up what was added on another screen when refreshed', async () => {
    await settle();
    expect(titles()).toEqual(['Chili']);
    next = [recipe(1, 'Chili'), recipe(2, 'Pancakes')]; // saved and planned from the phone
    service.refresh();
    await settle();
    expect(titles()).toEqual(['Chili', 'Pancakes']);
  });

  it('keeps what it had when a refresh fails, rather than emptying or throwing', async () => {
    await settle();
    expect(titles()).toEqual(['Chili']); // shown, as the meals screen shows it
    next = new ApiError("Couldn't reach the calendar server", 0, true);
    service.refresh();
    await settle();
    expect(titles()).toEqual(['Chili']);
    next = [recipe(1, 'Chili'), recipe(2, 'Pancakes')];
    service.refresh();
    await settle();
    expect(titles()).toEqual(['Chili', 'Pancakes']);
  });
});

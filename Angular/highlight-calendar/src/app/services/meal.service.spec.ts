import { ApplicationRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PendingRecipe, Recipe } from '../models';
import { ApiClient, ApiError } from './api-client';
import { MealService } from './meal.service';
import { NotificationService } from './notification.service';

describe('MealService', () => {
  /** What the fake server answers GET /api/recipes with next: a list, or a failure. */
  let next: Recipe[] | ApiError;
  let service: MealService;
  /** Times the notification center was asked to load again. */
  let notificationRefreshes: number;
  /** What the fake server was sent: method and path. */
  let sent: string[];
  /** What the fake server has waiting for review. */
  let waiting: PendingRecipe[];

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
    notificationRefreshes = 0;
    sent = [];
    waiting = [];
    TestBed.configureTestingModule({
      providers: [
        {
          provide: ApiClient,
          useValue: {
            get: async (url: string) => {
              if (url.startsWith('/api/pending-recipes')) return waiting;
              if (!url.startsWith('/api/recipes')) return [];
              if (next instanceof ApiError) throw next;
              return next;
            },
            send: async (method: string, url: string) => {
              sent.push(`${method} ${url}`);
              if (method !== 'DELETE' && url.includes('/404'))
                throw new ApiError('That recipe is no longer waiting to be checked', 404, false);
              if (url === '/api/recipes' && sent.includes('GONE'))
                throw new ApiError('That recipe was already saved or discarded', 404, false);
              if (url === '/api/recipes') return recipe(9, 'Soup');
              return { id: 5, recipe: {}, duplicates: [] };
            },
          },
        },
        {
          provide: NotificationService,
          useValue: { refresh: async () => void notificationRefreshes++ },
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

  it('has the notification center load again when the review list changes, so it matches on every screen', async () => {
    await service.addPending({} as never, 'url');
    await service.updatePending(5, {} as never);
    await service.discardPending(5);
    expect(notificationRefreshes).toBe(3);
    await service.addRecipe({ title: 'Soup', pending_id: 6 } as never);
    expect(notificationRefreshes).toBe(4);
    await service.addRecipe({ title: 'Stew' } as never); // not from the review list: nothing to change
    expect(notificationRefreshes).toBe(4);
    expect(sent).toContain('DELETE /api/pending-recipes/5');
  });

  const waitingOne = (id: number) => ({ id, recipe: {}, duplicates: [] }) as unknown as PendingRecipe;

  it("asks the server for one to review, so one checked on another screen isn't opened", async () => {
    waiting = [waitingOne(1), waitingOne(2)];
    service.pending.set([waitingOne(1), waitingOne(2), waitingOne(3)]); // a minute old
    expect((await service.latestPending(2))?.id).toBe(2);
    expect(notificationRefreshes).toBe(0);
    expect(await service.latestPending(3)).toBeNull(); // checked on the phone meanwhile
    expect(service.pending().map((p) => p.id)).toEqual([1, 2]);
    expect(notificationRefreshes).toBe(1); // its notification goes too
  });

  it('takes one off the list when saving finds it was checked on another screen', async () => {
    service.pending.set([waitingOne(6)]);
    sent.push('GONE');
    await expect(service.addRecipe({ title: 'Soup', pending_id: 6 } as never)).rejects.toThrow('already saved');
    expect(service.pending()).toEqual([]);
    expect(notificationRefreshes).toBe(1);
  });
});

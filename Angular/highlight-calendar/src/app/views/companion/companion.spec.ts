import { Component, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingRecipe } from '../../models';
import { IconService, MealService, PendingEventsService } from '../../services';
import { RecipeImport } from '../../complex/recipe-import/recipe-import';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { Companion } from './companion';

/** Stands in for the photo flow, whose event form loads from the server as soon as it is shown. */
@Component({ selector: 'hl-photo-events', template: '<ng-content />' })
class FakePhotoEvents {
  readonly others = input(0);
  readonly calls: string[] = [];
  scan() {
    this.calls.push('scan');
  }
  open() {
    this.calls.push('open');
  }
  close() {
    this.calls.push('close');
  }
}

/** Stands in for the recipe import, which needs a server. */
@Component({ selector: 'hl-recipe-import', template: '' })
class FakeRecipeImport {
  readonly reviewed: PendingRecipe[] = [];
  /** Whether the next one asked for is still waiting on the server. */
  stillWaiting = true;
  async review(p: PendingRecipe) {
    this.reviewed.push(p);
    return this.stillWaiting;
  }
  fromShare() {}
}

const waitingRecipe = (id: number, title: string): PendingRecipe => ({
  id,
  recipe: {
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
  },
  source: 'url',
  source_detail: null,
  created_at: '',
  updated_at: '',
  duplicates: [],
});

describe('Companion', () => {
  let component: Companion;
  let fixture: ComponentFixture<Companion>;
  let recipes: ReturnType<typeof signal<PendingRecipe[]>>;
  let eventCount: number;
  let refreshes: number;

  beforeEach(async () => {
    recipes = signal<PendingRecipe[]>([]);
    eventCount = 2;
    refreshes = 0;
    await TestBed.configureTestingModule({
      // The real one fetches icons/*.svg, which there is no server for in a test
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: PendingEventsService,
          useValue: { load: async () => undefined, count: () => eventCount, loaded: () => true, items: signal([]) },
        },
        {
          provide: MealService,
          useValue: {
            pending: recipes,
            recipes: () => [],
            pendingSettled: () => true,
            refreshPending: () => refreshes++,
          },
        },
      ],
      imports: [Companion],
    })
      .overrideComponent(Companion, {
        remove: { imports: [PhotoEvents, RecipeImport] },
        add: { imports: [FakePhotoEvents, FakeRecipeImport] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(Companion);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('says how many events are waiting', () => {
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('2 waiting');
  });

  const reviewTile = () =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll('hl-tile')].find((t) =>
      t.textContent?.includes('To review'),
    )!;

  it('counts recipes waiting for review on the To review tile, with the events', () => {
    recipes.set([waitingRecipe(1, 'Chili'), waitingRecipe(2, 'Pancakes')]);
    fixture.detectChanges();
    expect(reviewTile().textContent).toContain('4 waiting');
  });

  it('keeps To review open when only recipes are waiting', () => {
    eventCount = 0;
    recipes.set([waitingRecipe(1, 'Chili')]);
    fixture.detectChanges();
    expect(reviewTile().textContent).toContain('1 waiting');
    expect(reviewTile().querySelector('[disabled], [aria-disabled="true"]')).toBeNull();
  });

  const parts = () => ({
    sheet: fixture.debugElement.query((d) => d.componentInstance instanceof FakePhotoEvents)
      .componentInstance as FakePhotoEvents,
    form: fixture.debugElement.query((d) => d.componentInstance instanceof FakeRecipeImport)
      .componentInstance as FakeRecipeImport,
  });
  const pick = async (title: string) => {
    fixture.detectChanges();
    [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('hl-pending-recipe-list button')]
      .find((b) => b.textContent?.includes(title))!
      .click();
    await new Promise((r) => setTimeout(r)); // the review is asked for from the server first
  };

  it('opens a waiting recipe in its form, closing the sheet', async () => {
    const chili = waitingRecipe(1, 'Chili');
    recipes.set([chili]);
    await pick('Chili');
    expect(parts().sheet.calls).toEqual(['close']);
    expect(parts().form.reviewed).toEqual([chili]);
  });

  it('keeps the sheet open on one checked on another screen, while others are waiting', async () => {
    recipes.set([waitingRecipe(1, 'Chili'), waitingRecipe(2, 'Pancakes')]);
    parts().form.stillWaiting = false;
    await pick('Chili');
    expect(parts().sheet.calls).toEqual([]); // two events still wait, and Pancakes
  });

  it('loads the recipe list again when the app comes back into view', () => {
    (component as unknown as { onVisibility(): void }).onVisibility();
    expect(refreshes).toBe(1);
  });
});

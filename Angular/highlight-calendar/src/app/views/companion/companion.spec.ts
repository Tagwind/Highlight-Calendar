import { Component, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingRecipe } from '../../models';
import { IconService, MealService, NotificationService, PendingEventsService } from '../../services';
import { Agenda } from '../../complex/agenda/agenda';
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

/** Stands in for Up next, which loads events from the server. */
@Component({ selector: 'hl-agenda', template: '' })
class FakeAgenda {
  readonly start = input<Date>();
  readonly days = input(7);
  readonly limit = input<number | null>(null);
  readonly upcoming = input(false);
  readonly emptyText = input('');
  reloads = 0;
  reload() {
    this.reloads++;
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
  let eventCount: ReturnType<typeof signal<number>>;
  let refreshes: number;

  beforeEach(async () => {
    recipes = signal<PendingRecipe[]>([]);
    eventCount = signal(2);
    refreshes = 0;
    await TestBed.configureTestingModule({
      // The real one fetches icons/*.svg, which there is no server for in a test
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: PendingEventsService,
          useValue: {
            load: async () => undefined,
            count: eventCount,
            loaded: () => true,
            items: signal([]),
          },
        },
        {
          provide: NotificationService,
          useValue: { unseenCount: () => 0, centerOpen: signal(false), registerAction: () => undefined },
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
        remove: { imports: [Agenda, PhotoEvents, RecipeImport] },
        add: { imports: [FakeAgenda, FakePhotoEvents, FakeRecipeImport] },
      })
      .compileComponents();

    fixture = TestBed.createComponent(Companion);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  const reviewBar = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button.review');

  it('says how many events are waiting', () => {
    fixture.detectChanges();
    expect(reviewBar()!.textContent).toContain('2 to review');
    expect(reviewBar()!.textContent).toContain('2 events found for you');
  });

  it('counts recipes waiting for review with the events', () => {
    recipes.set([waitingRecipe(1, 'Chili'), waitingRecipe(2, 'Pancakes')]);
    fixture.detectChanges();
    expect(reviewBar()!.textContent).toContain('4 to review');
    expect(reviewBar()!.textContent).toContain('2 events and 2 recipes');
  });

  it('shows the review bar when only recipes are waiting, and opens the list from it', () => {
    eventCount.set(0);
    recipes.set([waitingRecipe(1, 'Chili')]);
    fixture.detectChanges();
    expect(reviewBar()!.textContent).toContain('1 to review');
    reviewBar()!.click();
    expect(parts().sheet.calls).toEqual(['open']);
  });

  it('has no review bar while nothing is waiting', () => {
    eventCount.set(0);
    fixture.detectChanges();
    expect(reviewBar()).toBeNull();
  });

  it('groups its buttons under Calendar, Family and Kitchen', () => {
    fixture.detectChanges();
    const titles = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.card__title')].map((h) =>
      h.textContent?.trim(),
    );
    expect(titles).toEqual(['Up next', 'Calendar', 'Family', 'Kitchen']);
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

  it('loads the recipe list and Up next again when the app comes back into view', () => {
    (component as unknown as { onVisibility(): void }).onVisibility();
    expect(refreshes).toBe(1);
    const agenda = fixture.debugElement.query((d) => d.componentInstance instanceof FakeAgenda)
      .componentInstance as FakeAgenda;
    expect(agenda.reloads).toBe(1);
  });
});

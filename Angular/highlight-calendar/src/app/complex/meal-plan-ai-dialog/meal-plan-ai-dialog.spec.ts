import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MealPlanCriteria, Recipe } from '../../models';
import { MealService } from '../../services';
import { MealPlanAiDialog, PlanDay } from './meal-plan-ai-dialog';

describe('MealPlanAiDialog', () => {
  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  const week: PlanDay[] = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(2026, 11, 20 + i),
    iso: `2026-12-${20 + i}`,
    today: i === 2,
  }));

  /** The dialog's protected parts, reached through a loose view for the test. */
  interface View {
    toggleDay(iso: string): void;
    toggleSlot(slot: string): void;
    onSubmit(event: Event): Promise<void>;
    recipesOnly(): boolean;
    notes: { set(value: string): void };
    problem(): string | null;
  }

  let sent: MealPlanCriteria[];
  let failWith: string | null;
  const recipes = signal<Partial<Recipe>[]>([{ id: 1, title: 'Chili' }]);

  async function open() {
    await TestBed.configureTestingModule({
      imports: [MealPlanAiDialog],
      providers: [
        {
          provide: MealService,
          useValue: {
            recipes,
            planWithAi: async (criteria: MealPlanCriteria) => {
              if (failWith) throw new Error(failWith);
              sent.push(criteria);
              return { id: 1, criteria, status: 'sent' };
            },
          },
        },
      ],
    }).compileComponents();
    const fixture = TestBed.createComponent(MealPlanAiDialog);
    fixture.componentRef.setInput('days', week);
    fixture.componentInstance.open.set(true);
    fixture.detectChanges();
    return { fixture, view: fixture.componentInstance as unknown as View };
  }

  beforeEach(() => {
    sent = [];
    failWith = null;
    recipes.set([{ id: 1, title: 'Chili' }]);
  });

  it('starts with dinners from today on, and sends what was chosen', async () => {
    const { fixture, view } = await open();
    view.toggleDay('2026-12-26'); // Saturday off
    view.toggleSlot('lunch');
    view.notes.set('  No fish ');
    await view.onSubmit(new Event('submit'));
    expect(sent).toEqual([
      {
        days: ['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'],
        slots: ['lunch', 'dinner'],
        recipes_only: true,
        avoid_repeats: true,
        notes: 'No fish',
      },
    ]);
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('needs a day and a meal, and says why Hermes could not be asked', async () => {
    const { view } = await open();
    view.toggleSlot('dinner');
    await view.onSubmit(new Event('submit'));
    expect(sent).toEqual([]);
    view.toggleSlot('dinner');
    failWith = "Plan with AI isn't set up";
    await view.onSubmit(new Event('submit'));
    expect(view.problem()).toBe("Plan with AI isn't set up");
  });

  it('suggests new dishes when the recipe box is empty', async () => {
    recipes.set([]);
    const { view } = await open();
    expect(view.recipesOnly()).toBe(false);
  });
});

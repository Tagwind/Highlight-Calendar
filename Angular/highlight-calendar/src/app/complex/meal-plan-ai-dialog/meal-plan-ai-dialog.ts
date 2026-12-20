import { Component, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { Dialog, Toggle } from '../../base-components';
import { MEAL_SLOT_LABELS, MEAL_SLOTS, MealPlanRequest, MealSlot } from '../../models';
import { MealService, ToastOptions } from '../../services';

/** A day the dialog offers: the shown week's. */
export interface PlanDay {
  date: Date;
  /** YYYY-MM-DD */
  iso: string;
  today: boolean;
}

/** What a page says once a plan is sent to Hermes. */
export function planSentToast(plan: MealPlanRequest): ToastOptions {
  const count = plan.criteria.days.length * plan.criteria.slots.length;
  return {
    title: 'Sent to Hermes',
    description: `Its picks for up to ${count} meal${count === 1 ? '' : 's'} will show here as suggestions.`,
  };
}

/** What a page says when a plan Hermes was working on has ended (MealService.checkPlan). */
export function planEndedToast(ended: MealPlanRequest): ToastOptions {
  return ended.status === 'done'
    ? {
        title: `Hermes suggested ${ended.suggested} meal${ended.suggested === 1 ? '' : 's'}`,
        description: ended.message ?? 'Tap one to keep or change it, or keep them all.',
        kind: 'success',
      }
    : { title: 'Hermes couldn’t plan the meals', description: ended.message ?? undefined, kind: 'error' };
}

/**
 * Asks Hermes to plan meals (Plan with AI): which days and meals to fill, from the recipe box only or with new
 * ideas too, whether to avoid repeats, and anything else it should know. Only empty meals get suggestions, which
 * wait on the plan until they are kept or removed. Sending closes it; `sent` gives back the request.
 *   <hl-meal-plan-ai-dialog [(open)]="open" [days]="days" (sent)="…" />
 */
@Component({
  selector: 'hl-meal-plan-ai-dialog',
  imports: [Dialog, Toggle],
  templateUrl: './meal-plan-ai-dialog.html',
  styleUrl: './meal-plan-ai-dialog.scss',
})
export class MealPlanAiDialog {
  readonly open = model(false);
  /** The days that can be chosen (the shown week). Those before today start unchosen. */
  readonly days = input<PlanDay[]>([]);

  readonly sent = output<MealPlanRequest>();

  private readonly meals = inject(MealService);

  protected readonly slots = MEAL_SLOTS;
  protected readonly slotLabels = MEAL_SLOT_LABELS;
  private readonly weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
  protected dayName = (d: Date) => this.weekday.format(d);

  protected readonly chosenDays = signal<ReadonlySet<string>>(new Set());
  protected readonly chosenSlots = signal<ReadonlySet<MealSlot>>(new Set(['dinner']));
  protected readonly recipesOnly = signal(true);
  protected readonly avoidRepeats = signal(true);
  protected readonly notes = signal('');

  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly daysError = computed(() => this.submitted() && !this.chosenDays().size);
  protected readonly slotsError = computed(() => this.submitted() && !this.chosenSlots().size);
  protected readonly noRecipes = computed(() => !this.meals.recipes().length);

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    const days = this.days();
    const todayIndex = days.findIndex((d) => d.today);
    // This week: today onwards. Another week: all of it (a past week is unlikely to be planned, but may be)
    const ahead = todayIndex >= 0 ? days.slice(todayIndex) : days;
    this.chosenDays.set(new Set(ahead.map((d) => d.iso)));
    this.chosenSlots.set(new Set(['dinner']));
    // An empty recipe box can only be planned with new ideas
    this.recipesOnly.set(!this.noRecipes());
    this.avoidRepeats.set(true);
    this.notes.set('');
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
  }

  protected toggleDay(iso: string) {
    this.chosenDays.update((set) => toggled(set, iso));
  }

  protected toggleSlot(slot: MealSlot) {
    this.chosenSlots.update((set) => toggled(set, slot));
  }

  protected async onSubmit(event: Event) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problem.set(null);
    if (this.daysError() || this.slotsError()) return;
    this.saving.set(true);
    try {
      const plan = await this.meals.planWithAi({
        days: this.days()
          .map((d) => d.iso)
          .filter((iso) => this.chosenDays().has(iso)),
        slots: MEAL_SLOTS.filter((s) => this.chosenSlots().has(s)),
        recipes_only: this.recipesOnly(),
        avoid_repeats: this.avoidRepeats(),
        notes: this.notes().trim() || null,
      });
      this.open.set(false);
      this.sent.emit(plan);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'Hermes could not be asked.');
    } finally {
      this.saving.set(false);
    }
  }
}

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

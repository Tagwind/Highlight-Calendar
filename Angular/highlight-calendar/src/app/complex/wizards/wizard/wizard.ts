import { booleanAttribute, Component, computed, contentChildren, effect, input, output, signal } from '@angular/core';
import { Button } from '../../../base-components';
import { WizardStep } from '../wizard-step/wizard-step';

@Component({
  selector: 'hl-wizard',
  imports: [Button],
  templateUrl: './wizard.html',
  styleUrl: './wizard.scss',
  host: { '[class.wide]': 'wide()' },
})
export class Wizard {
  steps = contentChildren(WizardStep);
  /** The button that leaves the wizard without finishing it. */
  cancelLabel = input('Cancel');
  /** Room for a whole settings panel in a step, instead of a dialog's width. */
  wide = input(false, { transform: booleanAttribute });
  index = signal(0);

  completed = output<void>();
  cancelled = output<void>();

  protected current = computed(() => this.steps()[this.index()]);
  protected nextLabel = computed(() =>
    this.index() === this.steps().length - 1 ? (this.current()?.finalLabel() ?? 'Finish') : 'Next',
  );

  constructor() {
    effect(() => {
      const i = this.index();
      this.steps().forEach((s, n) => s.active.set(n === i));
    });
  }

  async next() {
    const guard = this.current()?.beforeAdvance();
    if (guard && (await guard()) === false) return;
    if (this.index() >= this.steps().length - 1) {
      this.completed.emit();
      return;
    }
    this.index.update((i) => i + 1);
  }

  back() {
    if (this.index() > 0) this.index.update((i) => i - 1);
  }

  goToIndex(i: number) {
    if (i >= 0 && i < this.steps().length) this.index.set(i);
  }

  goTo(stepId: string) {
    const i = this.steps().findIndex((s) => s.stepId() === stepId);
    if (i !== -1) this.index.set(i);
  }

  reset() {
    this.index.set(0);
  }
}

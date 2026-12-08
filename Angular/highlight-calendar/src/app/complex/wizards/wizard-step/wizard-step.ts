import { Component, input, signal } from '@angular/core';

@Component({
  selector: 'hl-wizard-step',
  templateUrl: './wizard-step.html',
  styleUrl: './wizard-step.scss',
  host: { '[class.active]': 'active()' },
})
export class WizardStep {
  stepId = input('');
  heading = input('');
  finalLabel = input('Finish');
  /** Return false (or a promise of false) to stop the wizard from advancing */
  beforeAdvance = input<(() => boolean | Promise<boolean>) | undefined>(undefined);
  readonly active = signal(false); // set by the parent wizard
}

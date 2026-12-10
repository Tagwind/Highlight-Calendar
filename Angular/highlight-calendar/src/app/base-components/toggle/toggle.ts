import { booleanAttribute, Component, input, model } from '@angular/core';

/** On/off switch. <hl-toggle label="All day" [(checked)]="allDay" /> */
@Component({
  selector: 'hl-toggle',
  templateUrl: './toggle.html',
  styleUrl: './toggle.scss',
  host: { '[class.hl-disabled]': 'disabled()' },
})
export class Toggle {
  checked = model(false);
  disabled = input(false, { transform: booleanAttribute });
  label = input('');
  ariaLabel = input<string | null>(null); // for switches with no visible label
}

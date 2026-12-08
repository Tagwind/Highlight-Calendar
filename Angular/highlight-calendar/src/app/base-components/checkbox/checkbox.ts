import { Component, booleanAttribute, input, model } from '@angular/core';

@Component({
  selector: 'hl-checkbox',
  templateUrl: './checkbox.html',
  styleUrl: './checkbox.scss',
  host: { '[class.hl-disabled]': 'disabled()' },
})
export class Checkbox {
  checked = model(false);
  indeterminate = input(false, { transform: booleanAttribute });
  disabled = input(false, { transform: booleanAttribute });
  label = input('');
  ariaLabel = input<string | null>(null); // for boxes with no visible label
}

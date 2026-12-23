import { booleanAttribute, Component, input } from '@angular/core';
import { Icon } from '../../icon';

@Component({
  selector: 'hl-button',
  imports: [Icon],
  templateUrl: './button.html',
  styleUrl: './button.scss',
  host: { '[style.pointer-events]': 'disabled() ? "none" : null' },
})
export class Button {
  icon = input<string>();
  label = input('');
  disabled = input(false, { transform: booleanAttribute });
  selected = input(false, { transform: booleanAttribute });
  danger = input(false, { transform: booleanAttribute });
  /** What a screen reader says for an icon-only button. */
  ariaLabel = input<string | null>(null);
}

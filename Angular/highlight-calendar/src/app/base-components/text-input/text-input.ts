import { booleanAttribute, Component, ElementRef, input, model, viewChild } from '@angular/core';

export type TextInputType = 'text' | 'email' | 'password' | 'search' | 'tel' | 'url';

/**
 * Single-line text field styled like the other base components. Wraps the native input, so the mobile
 * keyboard, autofill and Enter-to-submit inside a <form> all keep working.
 * <hl-text-input ariaLabel="Name" placeholder="Name" [(value)]="name" />
 * For a visible <label>, pass inputId and point the label's `for` at the same id.
 */
@Component({
  selector: 'hl-text-input',
  templateUrl: './text-input.html',
  styleUrl: './text-input.scss',
})
export class TextInput {
  value = model('');
  type = input<TextInputType>('text');
  placeholder = input('');
  maxlength = input<number | null>(null);
  autocomplete = input('off');
  disabled = input(false, { transform: booleanAttribute });
  readonly = input(false, { transform: booleanAttribute });
  invalid = input(false, { transform: booleanAttribute });
  ariaLabel = input<string | null>(null);
  /** id put on the inner input, so an outside <label for> can reach it. */
  inputId = input<string | null>(null);
  /** id of the element with the error or hint text. */
  describedBy = input<string | null>(null);

  private field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  focus() {
    this.field().nativeElement.focus();
  }
}

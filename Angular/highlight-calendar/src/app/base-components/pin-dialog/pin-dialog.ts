import { booleanAttribute, Component, computed, effect, input, model, output, signal, untracked } from '@angular/core';
import { Dialog } from '../dialog/dialog';

/**
 * A number pad for typing a PIN, with a dot for each digit. Once every digit is in, `entered` fires with the PIN and
 * the dots empty again; whoever opened it decides whether it was right, and shows `error` if not.
 *   <hl-pin-dialog [(open)]="open" title="Enter PIN" [error]="wrong" (entered)="check($event)" />
 * The digits can also be typed on a keyboard.
 */
@Component({
  selector: 'hl-pin-dialog',
  imports: [Dialog],
  templateUrl: './pin-dialog.html',
  styleUrl: './pin-dialog.scss',
  host: { '(document:keydown)': 'onKey($event)' },
})
export class PinDialog {
  readonly open = model(false);
  readonly title = input('Enter PIN');
  readonly message = input('');
  /** Shown under the dots, e.g. "Wrong PIN". */
  readonly error = input<string | null>(null);
  /** Something is being done with the last PIN: the pad waits. */
  readonly busy = input(false, { transform: booleanAttribute });
  readonly length = input(4);
  readonly entered = output<string>();
  /** The dialog closed: by Cancel, Escape or a click outside, or by `open` being set to false. */
  readonly closed = output<void>();

  protected readonly digits = signal('');
  protected readonly dots = computed(() => Array.from({ length: this.length() }, (_, i) => i < this.digits().length));
  protected readonly keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.digits.set(''));
    });
  }

  protected press(digit: string) {
    if (this.busy() || this.digits().length >= this.length()) return;
    const next = this.digits() + digit;
    this.digits.set(next);
    if (next.length === this.length()) {
      // Let the last dot fill before the pad empties for the next try
      setTimeout(() => {
        this.digits.set('');
        this.entered.emit(next);
      }, 120);
    }
  }

  protected back() {
    if (!this.busy()) this.digits.update((d) => d.slice(0, -1));
  }

  protected cancel() {
    this.open.set(false);
  }

  protected onClosed() {
    this.digits.set('');
    this.closed.emit();
  }

  protected onKey(e: KeyboardEvent) {
    if (!this.open()) return;
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      this.press(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      this.back();
    }
  }
}

import { Component, ElementRef, input, signal, viewChild } from '@angular/core';
import { Button } from '../button/button';

/**
 * A value to copy somewhere else (an address, a code), shown in full with a Copy button.
 * <hl-copy-field ariaLabel="Redirect URI" [value]="uri" />
 * The clipboard API only works on https and localhost, and this app is usually opened at http://...local, so the
 * button falls back to selecting the text and the browser's own copy. When even that is refused, the text stays
 * selected, for Ctrl+C or a long press.
 */
@Component({
  selector: 'hl-copy-field',
  imports: [Button],
  templateUrl: './copy-field.html',
  styleUrl: './copy-field.scss',
})
export class CopyField {
  value = input('');
  ariaLabel = input<string | null>(null);

  protected copied = signal(false);
  private field = viewChild.required<ElementRef<HTMLInputElement>>('field');
  private timer: ReturnType<typeof setTimeout> | undefined;

  protected select() {
    this.field().nativeElement.select();
  }

  protected async copy() {
    let done = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(this.value());
        done = true;
      }
    } catch {
      // not allowed here: falls back below
    }
    if (!done) {
      this.select();
      try {
        done = document.execCommand('copy');
      } catch {
        done = false;
      }
    }
    if (done) {
      this.copied.set(true);
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.copied.set(false), 2000);
    }
  }
}

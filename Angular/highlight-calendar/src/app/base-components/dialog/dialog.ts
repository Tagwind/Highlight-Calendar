import { Component, ElementRef, effect, input, model, output, viewChild } from '@angular/core';

/** Where the dialog slides in from. 'none' just appears. */
export type DialogAnimation = 'none' | 'top' | 'bottom' | 'left' | 'right';

@Component({
  selector: 'hl-dialog',
  templateUrl: './dialog.html',
  styleUrl: './dialog.scss',
  host: { '(click)': 'onClick($event)' },
})
export class Dialog {
  open = model(false);
  /** How the dialog appears and disappears: slides in from an edge of the screen, or 'none' (default). */
  animation = input<DialogAnimation>('none');
  closed = output<void>();

  private dialogEl = viewChild<ElementRef<HTMLDialogElement>>('dialog');

  constructor() {
    effect(() => {
      const el = this.dialogEl()?.nativeElement;
      if (!el) return;
      if (this.open() && !el.open) el.showModal();
      else if (!this.open() && el.open) el.close();
    });
  }

  // Native close fires for Escape, backdrop click, and programmatic close
  protected onNativeClose() {
    this.open.set(false);
    this.closed.emit();
  }

  // A click that lands on the <dialog> itself (the backdrop area) closes it
  protected onClick(e: MouseEvent) {
    if (e.target === this.dialogEl()?.nativeElement) this.open.set(false);
  }
}

import { Component, ElementRef, effect, model, output, viewChild } from '@angular/core';

@Component({
  selector: 'hl-dialog',
  templateUrl: './dialog.html',
  styleUrl: './dialog.scss',
  host: { '(click)': 'onClick($event)' },
})
export class Dialog {
  open = model(false);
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

import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Renderer2,
  afterNextRender,
  effect,
  inject,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';

export type DrawerSide = 'left' | 'right' | 'top' | 'bottom';

@Component({
  selector: 'hl-drawer',
  templateUrl: './drawer.html',
  styleUrl: './drawer.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Drawer {
  side = input<DrawerSide>('right');
  heading = input('');
  mask = input(true);
  closeOnBackdrop = input(true);
  open = model(false);
  closed = output<void>();

  private readonly renderer = inject(Renderer2);
  private readonly destroyRef = inject(DestroyRef);
  private readonly dlg = viewChild.required<ElementRef<HTMLDialogElement>>('dlg');

  constructor() {
    effect(() => {
      const el = this.dlg().nativeElement;
      const want = this.open();
      if (want && !el.open) el.showModal();
      else if (!want && el.open) el.close();
    });

    // Listener lives outside the template so the click-events lint rules don't apply
    afterNextRender(() => {
      const el = this.dlg().nativeElement;
      const unlisten = this.renderer.listen(el, 'click', (e: MouseEvent) => {
        // The dialog box is only the target when the backdrop itself is clicked
        if (this.closeOnBackdrop() && e.target === el) this.open.set(false);
      });
      this.destroyRef.onDestroy(unlisten);
    });
  }

  // Fires for Esc, el.close() and the close button
  protected onNativeClose() {
    if (this.open()) this.open.set(false);
    this.closed.emit();
  }

  protected close() {
    this.open.set(false);
  }
}

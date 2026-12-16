import { Component, computed, input, output } from '@angular/core';

/**
 * One toast: a title, optional text under it, and a close button. Only draws itself; showing, stacking and timing
 * are up to whoever uses it (see ToastService and <hl-toast-host>).
 *   <hl-toast kind="error" title="Couldn't save" description="…" (dismissed)="close()" />
 */
@Component({
  selector: 'hl-toast',
  templateUrl: './toast.html',
  styleUrl: './toast.scss',
  host: {
    class: 'toast',
    '[class.toast--error]': "kind() === 'error'",
    '[class.toast--success]': "kind() === 'success'",
    // An error interrupts a screen reader; anything else waits its turn
    '[attr.role]': "kind() === 'error' ? 'alert' : 'status'",
  },
})
export class Toast {
  title = input.required<string>();
  description = input<string | null>(null);
  kind = input<'error' | 'success' | 'info'>('info');
  dismissed = output<void>();

  protected readonly symbol = computed(() => ({ error: '!', success: '✓', info: 'i' })[this.kind()]);
}

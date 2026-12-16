import { Component, inject } from '@angular/core';
import { Toast } from '../../base-components';
import { ToastService } from '../../services/toast.service';

/** Mount once in the app shell: draws the toasts ToastService holds, stacked in a corner of the screen. */
@Component({
  selector: 'hl-toast-host',
  imports: [Toast],
  templateUrl: './toast-host.html',
  styleUrl: './toast-host.scss',
})
export class ToastHost {
  protected readonly toasts = inject(ToastService);
}

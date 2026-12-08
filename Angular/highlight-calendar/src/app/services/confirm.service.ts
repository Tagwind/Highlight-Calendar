import { Injectable, signal } from '@angular/core';

export interface ConfirmOptions {
  title: string;
  message: string;
  /** Default "Confirm". */
  confirmLabel?: string;
  /** Default "Cancel". */
  cancelLabel?: string;
  /** Styles the confirm button as a destructive action (red). */
  danger?: boolean;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

/**
 * Replaces the browser's confirm(). Await it from anywhere:
 *
 *   if (!await this.confirm.ask({ title: 'Delete profile?', message: '…',
 *   confirmLabel: 'Delete', danger: true })) return;
 *
 * The dialog itself is the single <hl-confirm-dialog /> in the app shell.
 */
@Injectable({ providedIn: 'root' })
export class ConfirmService {
  /** The question currently on screen, or null. Read by <hl-confirm-dialog>. */
  readonly pending = signal<PendingConfirm | null>(null);

  /** Resolves true if the user confirms; false for Cancel, Escape or a click outside. */
  ask(options: ConfirmOptions): Promise<boolean> {
    this.pending()?.resolve(false); // a new question replaces any unanswered one
    return new Promise<boolean>((resolve) => this.pending.set({ ...options, resolve }));
  }

  /** Called by the dialog with the user's answer. */
  settle(confirmed: boolean) {
    const current = this.pending();
    if (!current) return;
    this.pending.set(null);
    current.resolve(confirmed);
  }
}

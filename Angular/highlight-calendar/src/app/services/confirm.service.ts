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

export interface ChoiceOption {
  value: string;
  label: string;
  /** Styles the button as a destructive action (red). */
  danger?: boolean;
}

export interface ChooseOptions {
  title: string;
  message: string;
  /** The answers, in the order shown. Cancel is added after them. */
  choices: ChoiceOption[];
  /** Default "Cancel". */
  cancelLabel?: string;
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

interface PendingChoice extends ChooseOptions {
  resolve: (value: string | null) => void;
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

  /** The question with more than two answers currently on screen, or null. Read by <hl-confirm-dialog>. */
  readonly pendingChoice = signal<PendingChoice | null>(null);

  /**
   * Like ask(), for questions with several answers, e.g. "This event / All events". Resolves with the chosen
   * value, or null for Cancel, Escape or a click outside.
   *
   *   const scope = await this.confirm.choose({ title: 'Delete repeating event', message: '…',
   *     choices: [{ value: 'this', label: 'This event' }, { value: 'all', label: 'All events', danger: true }] });
   */
  choose(options: ChooseOptions): Promise<string | null> {
    this.pendingChoice()?.resolve(null);
    return new Promise<string | null>((resolve) => this.pendingChoice.set({ ...options, resolve }));
  }

  /** Called by the dialog with the chosen value, or null for Cancel. */
  settleChoice(value: string | null) {
    const current = this.pendingChoice();
    if (!current) return;
    this.pendingChoice.set(null);
    current.resolve(value);
  }
}

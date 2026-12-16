import { Injectable, signal } from '@angular/core';

export type ToastKind = 'error' | 'success' | 'info';

export interface ToastOptions {
  /** The bold first line. */
  title: string;
  /** Smaller text under the title. */
  description?: string;
  /** Sets the color and how screen readers announce it. Default 'info'. */
  kind?: ToastKind;
  /** How long it stays before going on its own, in ms. 0 keeps it until it is closed. Default 6s, 10s for errors. */
  durationMs?: number;
  /** Showing again with the same key replaces the toast on screen instead of adding a second. */
  key?: string;
}

export interface Toast {
  id: number;
  title: string;
  description: string | null;
  kind: ToastKind;
  key: string | null;
}

const MAX_SHOWN = 4; // older ones make way, so a burst of failures can't cover the screen

/**
 * Short messages that pop up over whatever screen is open and go away on their own. Show one from anywhere:
 *   inject(ToastService).show({ title: 'Saved', kind: 'success' });
 *
 * They are drawn by the single <hl-toast-host /> in the app shell.
 */
@Injectable({ providedIn: 'root' })
export class ToastService {
  readonly items = signal<Toast[]>([]);

  private nextId = 1;
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();

  /** Shows a toast and returns its id. */
  show(options: ToastOptions): number {
    const kind = options.kind ?? 'info';
    const toast: Toast = {
      id: this.nextId++,
      title: options.title,
      description: options.description ?? null,
      kind,
      key: options.key ?? null,
    };
    if (toast.key) this.dismissKey(toast.key);
    const list = [...this.items(), toast];
    for (const old of list.slice(0, Math.max(0, list.length - MAX_SHOWN))) this.clearTimer(old.id);
    this.items.set(list.slice(-MAX_SHOWN));

    const duration = options.durationMs ?? (kind === 'error' ? 10_000 : 6_000);
    if (duration > 0) {
      this.timers.set(
        toast.id,
        setTimeout(() => this.dismiss(toast.id), duration),
      );
    }
    return toast.id;
  }

  dismiss(id: number) {
    this.clearTimer(id);
    this.items.update((list) => list.filter((t) => t.id !== id));
  }

  /** Closes the toast shown with this key, if it is still up. */
  dismissKey(key: string) {
    for (const t of this.items()) if (t.key === key) this.dismiss(t.id);
  }

  private clearTimer(id: number) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
  }
}

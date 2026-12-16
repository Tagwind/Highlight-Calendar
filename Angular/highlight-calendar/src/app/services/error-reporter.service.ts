import { inject, Injectable, Injector } from '@angular/core';
import { NotificationService } from './notification.service';
import { ToastService } from './toast.service';

/** An error that has already been shown to the user, so whoever catches it next needn't show it again. */
export function wasReported(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { reported?: unknown }).reported === true;
}

const OFFLINE_KEY = 'error:offline';
/** The same failure is shown again at most this often, so a screen that polls can't keep popping up toasts. */
const REPEAT_AFTER_MS = 5 * 60_000;

/**
 * Tells the user something went wrong: a toast on screen now, and an entry in the notification center for anyone
 * who missed it. ApiClient reports failed requests here by itself; call report() for anything else.
 *
 * The notification center entries are kept on this screen only. They are about what this screen tried to do, and
 * saving them could fail for the same reason the request did.
 */
@Injectable({ providedIn: 'root' })
export class ErrorReporter {
  private readonly toasts = inject(ToastService);
  // Fetched when first needed: NotificationService loads through ApiClient, which reports here
  private readonly injector = inject(Injector);
  private readonly lastShown = new Map<string, number>();
  private offline = false;

  /** Something failed that the user should know about. `error` gives the detail line, unless one is passed. */
  report(title: string, error?: unknown, description?: string) {
    if (wasReported(error)) return;
    this.show(`report:${title}`, title, description ?? messageOf(error));
  }

  /** Something broke that nothing caught: a bug, not something the user did. */
  unexpected(error: unknown) {
    if (wasReported(error)) return;
    this.show('unexpected', 'Something went wrong on this screen (reloading may help)', messageOf(error));
  }

  /** The server couldn't be reached. Shown once, until it can be reached again. */
  serverUnreachable() {
    if (this.offline) return;
    this.offline = true;
    const description = "Changes won't be saved and the screen may be out of date until it's back.";
    this.toasts.show({ title: "Can't reach the calendar server", description, kind: 'error', key: OFFLINE_KEY });
    this.notifications.notifyLocal({
      title: "Can't reach the calendar server",
      description,
      dropOffMinutes: 0, // stays until the connection comes back (serverReachable) or it is dismissed
      key: OFFLINE_KEY,
    });
  }

  /** A request got an answer. Clears the "can't reach" message if it was up. */
  serverReachable() {
    if (!this.offline) return;
    this.offline = false;
    this.toasts.dismissKey(OFFLINE_KEY);
    this.notifications.dismissLocalKey(OFFLINE_KEY);
    this.toasts.show({ title: 'Connected to the calendar server again', kind: 'success' });
  }

  /** The server answered with an error of its own (5xx) to `what`, e.g. "POST /api/events". */
  serverError(what: string, message: string) {
    this.show(`server:${what}`, 'The calendar server ran into a problem', `${message} (${what})`);
  }

  private show(key: string, title: string, description: string) {
    const now = Date.now();
    if (now - (this.lastShown.get(key) ?? 0) < REPEAT_AFTER_MS) return;
    this.lastShown.set(key, now);
    this.toasts.show({ title, description, kind: 'error', key });
    this.notifications.notifyLocal({ title, description, dropOffMinutes: 24 * 60, key });
  }

  private get notifications() {
    return this.injector.get(NotificationService);
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'No details were given.';
}

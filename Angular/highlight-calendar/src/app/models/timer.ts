/**
 * A kitchen-style countdown timer with its own name ("Pasta", "Screen time"). Kept on this device only.
 *
 * Running: `endsAt` is set and the time left is worked out from it, so a reload or a slow tab never loses time.
 * Paused: `endsAt` is null and `remainingMs` holds what was left.
 * Ringing: it has reached zero and its alarm is showing until it is dismissed.
 */
export interface KitchenTimer {
  id: string;
  name: string;
  /** The length it was set to, for the progress ring and for "Restart". */
  durationMs: number;
  /** When it reaches zero, in ms since the epoch; null while paused or ringing. */
  endsAt: number | null;
  /** What was left when it was paused. */
  remainingMs: number;
  ringing: boolean;
}

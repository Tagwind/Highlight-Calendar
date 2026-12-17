/**
 * Screens this media query matches get the companion app instead of the full calendar:
 * a phone held upright (narrow), or a touch phone turned on its side (short).
 * The 600px width matches the breakpoint the header bar and toasts already use.
 */
export const PHONE_MEDIA_QUERY = '(max-width: 600px), (max-height: 500px) and (pointer: coarse)';

/** True when the screen is phone-sized right now. */
export function isPhoneSized(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(PHONE_MEDIA_QUERY).matches;
}

/** The holiday overlays (complex/holiday-overlay), and the days each one shows on. */
export type OverlayName = 'christmas' | 'new_year';

export interface OverlayInfo {
  name: OverlayName;
  label: string;
  /** What it looks like, for Settings. */
  description: string;
  /** Its days, for Settings. */
  dates: string;
  /** True on the days it shows. */
  inSeason: (day: Date) => boolean;
}

export const OVERLAYS: readonly OverlayInfo[] = [
  {
    name: 'christmas',
    label: 'Christmas',
    description: 'Falling snow and a string of lights along the top.',
    dates: 'Dec 1 – 26',
    inSeason: (d) => d.getMonth() === 11 && d.getDate() <= 26,
  },
  {
    name: 'new_year',
    label: 'New Year',
    description: 'Fireworks and falling confetti.',
    dates: 'Dec 31 – Jan 1',
    inSeason: (d) => (d.getMonth() === 11 && d.getDate() === 31) || (d.getMonth() === 0 && d.getDate() === 1),
  },
];

/** The overlay whose days these are, or null. The seasons don't overlap. */
export function overlayOn(day: Date): OverlayName | null {
  return OVERLAYS.find((o) => o.inSeason(day))?.name ?? null;
}

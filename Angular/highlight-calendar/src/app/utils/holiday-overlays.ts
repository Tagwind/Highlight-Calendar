/** The holiday overlays (complex/holiday-overlay), and the days each one shows on. */
export type OverlayName =
  'new_year' | 'valentines' | 'st_patricks' | 'easter' | 'july_4' | 'halloween' | 'thanksgiving' | 'christmas';

export interface OverlayInfo {
  name: OverlayName;
  label: string;
  /** What it looks like, for Settings. */
  description: string;
  /** Its days, for Settings: this year's, or next year's once they're past. */
  dates: (today: Date) => string;
  /** True on the days it shows. */
  inSeason: (day: Date) => boolean;
}

const DAY_MS = 86_400_000;
const SHORT = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });

/** Easter Sunday (the Gregorian date, by the Meeus/Jones/Butcher method). */
export function easter(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

/** Thanksgiving in the US: the fourth Thursday in November. */
export function thanksgiving(year: number): Date {
  const first = new Date(year, 10, 1).getDay();
  return new Date(year, 10, 1 + ((4 - first + 7) % 7) + 21);
}

/** The six days before a holiday that moves, and the day itself. */
function weekUpTo(holiday: (year: number) => Date) {
  const span = (year: number) => {
    const end = holiday(year);
    return { start: new Date(end.getFullYear(), end.getMonth(), end.getDate() - 6), end };
  };
  return {
    inSeason: (day: Date) => {
      const { start, end } = span(day.getFullYear());
      return day.getTime() >= start.getTime() && day.getTime() < end.getTime() + DAY_MS;
    },
    dates: (today: Date) => {
      let { start, end } = span(today.getFullYear());
      if (today.getTime() >= end.getTime() + DAY_MS) ({ start, end } = span(today.getFullYear() + 1));
      return `${SHORT.format(start)} – ${SHORT.format(end)}`;
    },
  };
}

/** From one day to another in the same month (month 0 = January), every year. */
function days(month: number, first: number, last: number, label: string) {
  return {
    inSeason: (d: Date) => d.getMonth() === month && d.getDate() >= first && d.getDate() <= last,
    dates: () => label,
  };
}

/** In the order of the year. The seasons don't overlap (St. Patrick's comes before Easter, which can start Mar 16). */
export const OVERLAYS: readonly OverlayInfo[] = [
  {
    name: 'new_year',
    label: 'New Year',
    description: 'Fireworks and falling confetti.',
    dates: () => 'Dec 31 – Jan 1',
    inSeason: (d) => (d.getMonth() === 11 && d.getDate() === 31) || (d.getMonth() === 0 && d.getDate() === 1),
  },
  {
    name: 'valentines',
    label: "Valentine's Day",
    description: 'Hearts floating up the screen.',
    ...days(1, 7, 14, 'Feb 7 – 14'),
  },
  {
    name: 'st_patricks',
    label: "St. Patrick's Day",
    description: 'Falling shamrocks and gold coins.',
    ...days(2, 14, 17, 'Mar 14 – 17'),
  },
  {
    name: 'easter',
    label: 'Easter',
    description: 'Falling painted eggs. The week up to Easter Sunday, which moves each year.',
    ...weekUpTo(easter),
  },
  {
    name: 'july_4',
    label: 'Fourth of July',
    description: 'Red and blue fireworks and falling stars.',
    ...days(6, 1, 5, 'Jul 1 – 5'),
  },
  {
    name: 'halloween',
    label: 'Halloween',
    description: 'Bats, falling leaves and a cobweb in the corner.',
    ...days(9, 15, 31, 'Oct 15 – 31'),
  },
  {
    name: 'thanksgiving',
    label: 'Thanksgiving',
    description: 'Falling autumn leaves. The week up to Thanksgiving Day, which moves each year.',
    ...weekUpTo(thanksgiving),
  },
  {
    name: 'christmas',
    label: 'Christmas',
    description: 'Falling snow and a string of lights along the top.',
    ...days(11, 1, 26, 'Dec 1 – 26'),
  },
];

/** The overlay whose days these are, or null. */
export function overlayOn(day: Date): OverlayName | null {
  return OVERLAYS.find((o) => o.inSeason(day))?.name ?? null;
}

import { Component, computed, input } from '@angular/core';
import { OverlayName } from '../../utils/holiday-overlays';

/** What moves across the screen: drawn with CSS (flake, snowflake, confetti) or a shape in the template's <defs>. */
type Kind = 'flake' | 'snowflake' | 'confetti' | 'heart' | 'shamrock' | 'coin' | 'egg' | 'star' | 'bat' | 'leaf';

interface Group {
  kind: Kind;
  count: number;
  colors: string[];
  /** Size in px: the smallest and the biggest. */
  size: [number, number];
  /** Seconds to cross the screen: the fastest and the slowest. */
  speed: [number, number];
  /** Floats up from the bottom instead of falling. */
  rise?: boolean;
  /** Turns over as it goes. */
  spin?: boolean;
}

interface Look {
  /** A string of lights along the top. */
  lights?: boolean;
  /** A cobweb in the top corner. */
  web?: boolean;
  /** Fireworks: the colors they come in. */
  fireworks?: string[];
  groups: Group[];
}

const LOOKS: Record<OverlayName, Look> = {
  christmas: {
    lights: true,
    groups: [
      { kind: 'snowflake', count: 18, colors: ['#8db7e2'], size: [5, 11], speed: [10, 20] },
      { kind: 'flake', count: 18, colors: ['#f1f7fd'], size: [5, 11], speed: [10, 20] },
    ],
  },
  new_year: {
    fireworks: ['#fbc02d', '#e53935', '#1e88e5', '#d81b60', '#43a047'],
    groups: [
      {
        kind: 'confetti',
        count: 32,
        colors: ['#e53935', '#fbc02d', '#43a047', '#1e88e5', '#8e24aa', '#f4511e'],
        size: [7, 7],
        speed: [8, 15],
        spin: true,
      },
    ],
  },
  valentines: {
    groups: [
      {
        kind: 'heart',
        count: 26,
        colors: ['#e53935', '#ec407a', '#f06292', '#d81b60'],
        size: [14, 26],
        speed: [12, 22],
        rise: true,
      },
    ],
  },
  st_patricks: {
    groups: [
      { kind: 'shamrock', count: 24, colors: ['#2e7d32', '#43a047', '#66bb6a'], size: [14, 24], speed: [11, 20] },
      { kind: 'coin', count: 8, colors: ['#f9c22e'], size: [12, 16], speed: [9, 14], spin: true },
    ],
  },
  easter: {
    groups: [
      {
        kind: 'egg',
        count: 20,
        colors: ['#f48fb1', '#81d4fa', '#a5d6a7', '#ffe082', '#b39ddb'],
        size: [16, 26],
        speed: [13, 22],
      },
    ],
  },
  july_4: {
    fireworks: ['#d32f2f', '#1565c0', '#90a4ae'],
    groups: [{ kind: 'star', count: 22, colors: ['#d32f2f', '#1565c0'], size: [10, 18], speed: [9, 16], spin: true }],
  },
  halloween: {
    web: true,
    groups: [
      { kind: 'bat', count: 12, colors: ['#37474f', '#263238'], size: [34, 50], speed: [14, 24], rise: true },
      {
        kind: 'leaf',
        count: 16,
        colors: ['#ef6c00', '#f57c00', '#6a1b9a'],
        size: [14, 22],
        speed: [10, 18],
        spin: true,
      },
    ],
  },
  thanksgiving: {
    groups: [
      {
        kind: 'leaf',
        count: 30,
        colors: ['#d84315', '#ef6c00', '#f9a825', '#8d6e63', '#c62828'],
        size: [14, 24],
        speed: [10, 19],
        spin: true,
      },
    ],
  },
};

/** Bulbs on the string of lights, two to each loop of wire. */
const LOOPS = 12;
/** How far each loop of wire hangs down, in px. */
const SAG = 8;
const BULB_COLORS = ['#e53935', '#fbc02d', '#43a047', '#1e88e5', '#d81b60'];
const BURSTS = 5;
const SPARKS = 18;

/**
 * A holiday's decorations over the whole screen (LOOKS: snow and lights for Christmas, fireworks for the New Year,
 * hearts for Valentine's Day, and so on). Taps go straight through it, and screen readers skip it. Drawn with a few
 * dozen small shapes moved by CSS, so the wall display's Pi keeps up. Where and when it shows is the app shell's
 * (app.html).
 */
@Component({
  selector: 'hl-holiday-overlay',
  templateUrl: './holiday-overlay.html',
  styleUrl: './holiday-overlay.scss',
  host: { 'aria-hidden': 'true' },
})
export class HolidayOverlay {
  readonly name = input.required<OverlayName>();

  protected readonly look = computed(() => LOOKS[this.name()]);

  /** The wire: one dip per loop, across a 1200 × 40 box stretched to the screen's width. */
  protected readonly wire = Array.from({ length: LOOPS }, (_, i) => {
    const w = 1200 / LOOPS;
    return `${i ? '' : 'M0,2 '}Q${(i + 0.5) * w},${2 + 2 * SAG} ${(i + 1) * w},2`;
  }).join(' ');

  protected readonly bulbs = computed(() => {
    const random = seeded(1);
    return Array.from({ length: LOOPS * 2 }, (_, i) => {
      const t = i % 2 ? 0.7 : 0.3; // along the loop
      const loop = Math.floor(i / 2);
      return {
        x: ((loop + t) / LOOPS) * 100,
        y: 2 + 4 * SAG * t * (1 - t), // where the wire is there
        color: BULB_COLORS[i % BULB_COLORS.length],
        delay: -random() * 3,
      };
    });
  });

  /** Everything falling or rising, mixed so one group isn't all on one side. */
  protected readonly items = computed(() => {
    const random = seeded(nameSeed(this.name()));
    const between = ([low, high]: [number, number]) => low + random() * (high - low);
    return this.look().groups.flatMap((g) =>
      Array.from({ length: g.count }, (_, i) => {
        const speed = between(g.speed);
        return {
          kind: g.kind,
          color: g.colors[i % g.colors.length],
          size: between(g.size),
          rise: !!g.rise,
          spin: !!g.spin,
          x: random() * 100,
          speed,
          delay: -random() * speed, // already on its way when it appears
          sway: 2.5 + random() * 2,
          turn: 1.5 + random() * 2.5,
          drift: (random() - 0.5) * 70,
        };
      }),
    );
  });

  protected readonly bursts = computed(() => {
    const colors = this.look().fireworks;
    if (!colors) return [];
    const random = seeded(4);
    return Array.from({ length: BURSTS }, (_, i) => {
      // two colors to a firework
      const pair = [colors[i % colors.length], colors[(i + 1) % colors.length]];
      const radius = 60 + random() * 50;
      return {
        x: 10 + ((i + random() * 0.6) / BURSTS) * 80, // spread across the screen
        y: 10 + random() * 30,
        every: 4 + random() * 2.5,
        delay: -random() * 6,
        sparks: Array.from({ length: SPARKS }, (_, s) => {
          const angle = (s / SPARKS) * Math.PI * 2;
          return {
            dx: Math.cos(angle) * radius,
            dy: Math.sin(angle) * radius,
            // a streak pointing the way it flies
            turn: angle + Math.PI / 2,
            color: pair[s % 2],
          };
        }),
      };
    });
  });
}

function nameSeed(name: string): number {
  return [...name].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) % 100_000;
}

/** The same "random" numbers every time, so the decorations don't jump about when redrawn. */
function seeded(seed: number): () => number {
  let a = seed * 2654435761;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

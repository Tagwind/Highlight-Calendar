import { Component, computed, input } from '@angular/core';
import { OverlayName } from '../../utils/holiday-overlays';

/** Bulbs on the string of lights, two to each loop of wire. */
const LOOPS = 12;
/** How far each loop of wire hangs down, in px. */
const SAG = 8;
const BULB_COLORS = ['#e53935', '#fbc02d', '#43a047', '#1e88e5', '#d81b60'];
const FLAKES = 36;
const CONFETTI = 32;
const CONFETTI_COLORS = ['#e53935', '#fbc02d', '#43a047', '#1e88e5', '#8e24aa', '#f4511e'];
const BURSTS = 5;
const SPARKS = 18;
const SPARK_COLORS = ['#fbc02d', '#e53935', '#1e88e5', '#d81b60', '#43a047'];

/**
 * A holiday's decorations over the whole screen: snow and a string of lights for Christmas, fireworks and confetti
 * for the New Year. Taps go straight through it, and screen readers skip it. Drawn with a few dozen small shapes
 * moved by CSS, so the wall display's Pi keeps up. Where and when it shows is the app shell's (app.html).
 */
@Component({
  selector: 'hl-holiday-overlay',
  templateUrl: './holiday-overlay.html',
  styleUrl: './holiday-overlay.scss',
  host: { 'aria-hidden': 'true' },
})
export class HolidayOverlay {
  readonly name = input.required<OverlayName>();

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

  protected readonly flakes = computed(() => {
    const random = seeded(2);
    return Array.from({ length: FLAKES }, (_, i) => ({
      x: random() * 100,
      // every other one a snowflake shape, the rest round flakes
      shape: i % 2 === 0,
      size: 5 + random() * 6,
      fall: 10 + random() * 10,
      delay: -random() * 20, // already falling when it appears
      sway: 2.5 + random() * 2,
      drift: (random() - 0.5) * 60,
    }));
  });

  protected readonly confetti = computed(() => {
    const random = seeded(3);
    return Array.from({ length: CONFETTI }, (_, i) => ({
      x: random() * 100,
      color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
      fall: 8 + random() * 7,
      delay: -random() * 15,
      spin: 1.2 + random() * 1.8,
      drift: (random() - 0.5) * 80,
    }));
  });

  protected readonly bursts = computed(() => {
    const random = seeded(4);
    return Array.from({ length: BURSTS }, (_, i) => {
      // two colors to a firework
      const colors = [SPARK_COLORS[i % SPARK_COLORS.length], SPARK_COLORS[(i + 2) % SPARK_COLORS.length]];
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
            color: colors[s % 2],
          };
        }),
      };
    });
  });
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

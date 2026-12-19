import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  input,
  output,
  untracked,
  viewChild,
} from '@angular/core';
import { HouseMap } from '../../models';
import {
  drawBase,
  drawParchment,
  drawRobot,
  inkStrokes,
  revealOrder,
  roomAt,
  roomCentres,
  roomOutline,
  TILE,
} from '../../utils/house-map-art';

/** Frames a second for the animation (glows flicker, the selection marches, the vacuum bobs). Low, for the Pi. */
const FPS = 12;
/** ...and while the map draws itself in, smoother. */
const DRAWING_FPS = 30;

/** How the map draws itself in, in ms from opening: the ink outline, then the colour washing in behind it. */
const INK_MS = 1400;
const COLOUR_FROM_MS = 700;
const COLOUR_MS = 1600;
/** Then the room names pop in one after another, and the evening light fades up. */
const DRAWN_MS = COLOUR_FROM_MS + COLOUR_MS;
const LABEL_GAP_MS = 90;
const SETTLE_MS = 900;
const INK = '#3b2814';
const PEN = '#ffd75a';

function clamp01(n: number) {
  return Math.min(1, Math.max(0, n));
}

/** Eases out: quick to start, gentle to finish. */
function easeOut(n: number) {
  return 1 - (1 - n) ** 3;
}

/**
 * The house map: the house from above in pixel art, at night when it's night. Rooms with something on (a light,
 * a playing speaker) glow, the chosen room is outlined, and the vacuum sits at its dock or bustles about the room it's
 * cleaning. Tapping a room chooses it.
 */
@Component({
  selector: 'hl-house-map',
  templateUrl: './house-map.html',
  styleUrl: './house-map.scss',
})
export class HouseMapView {
  readonly map = input.required<HouseMap>();
  /** Rooms with something on, by id: they glow. */
  readonly glowing = input<string[]>([]);
  /** The chosen room's id. */
  readonly selected = input<string | null>(null);
  /** The vacuum's state: 'docked', 'cleaning', 'returning'… (null: no vacuum). */
  readonly vacuumState = input<string | null>(null);
  /** The room the vacuum was sent to clean, while it's cleaning it. */
  readonly vacuumRoom = input<string | null>(null);

  readonly roomSelect = output<string>();

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  protected readonly width = computed(() => this.map().width * TILE);
  protected readonly height = computed(() => this.map().height * TILE);
  protected readonly label = computed(
    () =>
      `Map of the house: ${this.map()
        .rooms.map((r) => r.name)
        .join(', ')}. Choose a room from the list to see it.`,
  );

  private readonly centres = computed(() => roomCentres(this.map()));
  private readonly base = computed(() => {
    const image = drawBase(this.map());
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')?.putImageData(image, 0, 0);
    return canvas;
  });
  private readonly outline = computed(() => {
    const id = this.selected();
    return id ? roomOutline(this.map(), id) : [];
  });
  private readonly parchment = computed(() => {
    const image = drawParchment(this.width(), this.height());
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    canvas.getContext('2d')?.putImageData(image, 0, 0);
    return canvas;
  });
  private readonly strokes = computed(() => inkStrokes(this.map()));
  private readonly reveal = computed(() => revealOrder(this.map()));
  private shade: HTMLCanvasElement | null = null;
  /** When the map started drawing itself in (performance.now()); it draws in again whenever the map changes. */
  private drawingFrom = 0;
  /** No drawing in when the device asks for less motion. */
  private readonly stillness =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor() {
    let frame = 0;
    let last = 0;
    let handle = 0;
    effect(() => {
      this.map();
      untracked(() => (this.drawingFrom = performance.now()));
    });
    const loop = (now: number) => {
      handle = requestAnimationFrame(loop);
      const elapsed = this.stillness ? Infinity : now - this.drawingFrom;
      const fps = elapsed < DRAWN_MS + SETTLE_MS + this.map().rooms.length * LABEL_GAP_MS ? DRAWING_FPS : FPS;
      if (now - last < 1000 / fps) return;
      last = now;
      frame++;
      if (elapsed < DRAWN_MS) this.drawIn(elapsed);
      else this.draw(frame, elapsed - DRAWN_MS);
    };
    afterNextRender(() => {
      // No 2D canvas (tests): nothing to draw
      if (!this.canvas().nativeElement.getContext('2d')) return;
      handle = requestAnimationFrame(loop);
    });
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(handle));
  }

  protected onClick(event: MouseEvent) {
    const canvas = this.canvas().nativeElement;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor((((event.clientX - rect.left) / rect.width) * canvas.width) / TILE);
    const y = Math.floor((((event.clientY - rect.top) / rect.height) * canvas.height) / TILE);
    const room = roomAt(this.map(), x, y);
    if (room) this.roomSelect.emit(room.id);
  }

  /**
   * The map drawing itself in: ink sketching the rooms' outlines on old paper, spreading out from the dock, and the
   * colour washing in behind it while the ink fades.
   */
  private drawIn(elapsed: number) {
    const canvas = this.canvas().nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const map = this.map();
    ctx.imageSmoothingEnabled = false;
    ctx.globalAlpha = 1;
    ctx.drawImage(this.parchment(), 0, 0);

    // The colour, tile by tile, each fading in as the wave passes it
    const colour = easeOut(clamp01((elapsed - COLOUR_FROM_MS) / COLOUR_MS));
    if (colour > 0) {
      const { order, max } = this.reveal();
      const front = colour * (max + 3);
      const base = this.base();
      for (let y = 0; y < map.height; y++) {
        for (let x = 0; x < map.width; x++) {
          const alpha = clamp01((front - order[y * map.width + x]) / 3);
          if (!alpha) continue;
          ctx.globalAlpha = alpha;
          ctx.drawImage(base, x * TILE, y * TILE, TILE, TILE, x * TILE, y * TILE, TILE, TILE);
        }
      }
      ctx.globalAlpha = 1;
    }

    // The ink: the strokes drawn so far, the newest glowing like a pen nib, all fading as the colour arrives
    const strokes = this.strokes();
    const drawn = Math.floor(easeOut(clamp01(elapsed / INK_MS)) * strokes.length);
    ctx.lineCap = 'round';
    ctx.lineWidth = 2;
    ctx.strokeStyle = INK;
    ctx.globalAlpha = 1 - colour * 0.85;
    ctx.beginPath();
    for (let i = 0; i < drawn; i++) {
      const [x1, y1, x2, y2] = strokes[i];
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    if (drawn < strokes.length) {
      ctx.strokeStyle = PEN;
      ctx.lineWidth = 3;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      for (let i = Math.max(0, drawn - 24); i < drawn; i++) {
        const [x1, y1, x2, y2] = strokes[i];
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  /** settled: ms since the map finished drawing in (the names pop in and the light fades up over the first second). */
  private draw(frame: number, settled = Infinity) {
    const canvas = this.canvas().nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { width, height } = canvas;
    const centres = this.centres();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.base(), 0, 0);

    // Night: the house in the dark, with light spilling from the rooms that have something on
    const hour = new Date().getHours();
    const fadeUp = clamp01(settled / SETTLE_MS);
    const darkness = (hour >= 20 || hour < 6 ? 0.55 : hour >= 18 || hour < 8 ? 0.35 : 0.12) * fadeUp;
    const shade = (this.shade ??= document.createElement('canvas'));
    shade.width = width;
    shade.height = height;
    const sctx = shade.getContext('2d')!;
    sctx.fillStyle = `rgba(8, 10, 38, ${darkness})`;
    sctx.fillRect(0, 0, width, height);
    sctx.globalCompositeOperation = 'destination-out';
    const flicker = 1 + Math.sin(frame / 3) * 0.04;
    for (const id of this.glowing()) {
      const c = centres.get(id);
      if (!c) continue;
      const r = TILE * 7 * flicker;
      const g = sctx.createRadialGradient(c.x * TILE, c.y * TILE, 0, c.x * TILE, c.y * TILE, r);
      g.addColorStop(0, 'rgba(0,0,0,1)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = g;
      sctx.fillRect(c.x * TILE - r, c.y * TILE - r, r * 2, r * 2);
    }
    ctx.drawImage(shade, 0, 0);
    for (const id of this.glowing()) {
      const c = centres.get(id);
      if (!c) continue;
      const r = TILE * 6 * flicker;
      const g = ctx.createRadialGradient(c.x * TILE, c.y * TILE, 0, c.x * TILE, c.y * TILE, r);
      g.addColorStop(0, 'rgba(255, 196, 110, 0.28)');
      g.addColorStop(1, 'rgba(255, 196, 110, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(c.x * TILE - r, c.y * TILE - r, r * 2, r * 2);
    }

    // The chosen room: a gold outline, marching
    if (this.outline().length) {
      ctx.save();
      ctx.strokeStyle = '#ffd75a';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.lineDashOffset = -frame;
      ctx.beginPath();
      for (const [x1, y1, x2, y2] of this.outline()) {
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.globalAlpha = fadeUp;
    this.drawVacuum(ctx, frame);
    ctx.globalAlpha = 1;
    this.drawLabels(ctx, frame, settled);
  }

  private drawVacuum(ctx: CanvasRenderingContext2D, frame: number) {
    const state = this.vacuumState();
    const dock = this.map().dock;
    if (!state || !dock) return;
    const cleaning = state === 'cleaning';
    const room = cleaning ? this.centres().get(this.vacuumRoom() ?? '') : undefined;
    let x = (dock[0] + 0.5) * TILE;
    let y = (dock[1] + 0.5) * TILE;
    if (room) {
      // Somewhere in the room it was sent to, wandering (HA doesn't say where exactly)
      x = room.x * TILE + Math.sin(frame / 9) * TILE * 1.5;
      y = room.y * TILE + Math.sin(frame / 7) * TILE;
    } else if (cleaning) {
      y += Math.sin(frame / 2) * 1.5;
    }
    drawRobot(ctx, x, y, cleaning ? frame % 4 < 2 : true);
    ctx.font = 'bold 8px ui-monospace, monospace';
    if (cleaning) {
      // dust puffs behind it
      ctx.fillStyle = 'rgba(230, 230, 240, 0.7)';
      for (let i = 0; i < 3; i++) {
        const t = (frame + i * 4) % 12;
        ctx.fillRect(x - 8 - t, y + 4 - (t >> 1), 2, 2);
      }
    } else if (state === 'docked') {
      // asleep
      const t = frame % 24;
      ctx.fillStyle = `rgba(255, 255, 255, ${1 - t / 24})`;
      ctx.fillText('z', x + 6, y - 6 - t / 2);
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, frame: number, settled: number) {
    ctx.font = 'bold 9px ui-monospace, Menlo, Consolas, monospace';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    for (const [index, room] of this.map().rooms.entries()) {
      const c = this.centres().get(room.id);
      if (!c) continue;
      // each name pops in after the one before, growing a little past full size and settling
      const pop = clamp01((settled - index * LABEL_GAP_MS) / 220);
      if (!pop) continue;
      const grow = pop < 1 ? 0.6 + Math.sin(pop * Math.PI * 0.75) * 0.55 : 1;
      ctx.save();
      ctx.globalAlpha = pop;
      ctx.translate(c.x * TILE, c.y * TILE);
      ctx.scale(grow, grow);
      ctx.translate(-c.x * TILE, -c.y * TILE);
      const chosen = room.id === this.selected();
      const text = room.name;
      const w = Math.ceil(ctx.measureText(text).width) + 8;
      const x = Math.round(c.x * TILE - w / 2);
      const y = Math.round(c.y * TILE - 6);
      ctx.fillStyle = chosen ? 'rgba(42, 30, 8, 0.9)' : 'rgba(14, 22, 84, 0.82)';
      ctx.fillRect(x, y, w, 12);
      ctx.strokeStyle = chosen ? '#ffd75a' : 'rgba(232, 236, 255, 0.9)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 11);
      ctx.fillStyle = chosen ? '#ffe9a3' : '#ffffff';
      ctx.fillText(text, Math.round(c.x * TILE), y + 6.5);
      if (chosen) {
        // a bobbing arrow above the chosen room's name
        const bob = Math.round(Math.sin(frame / 2) * 2);
        ctx.fillStyle = '#ffd75a';
        const ax = Math.round(c.x * TILE);
        ctx.beginPath();
        ctx.moveTo(ax - 4, y - 8 + bob);
        ctx.lineTo(ax + 4, y - 8 + bob);
        ctx.lineTo(ax, y - 3 + bob);
        ctx.fill();
      }
      ctx.restore();
    }
  }
}

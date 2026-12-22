import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Injector,
  input,
  model,
  Renderer2,
  signal,
  viewChild,
} from '@angular/core';
import { Icon } from '../../../../icon';
import { AvatarComponent } from '../../../../base-components';

// ← Keep your own list of icon file names here (the names registered in icon.service.ts)
export const DEFAULT_PROFILE_ICONS = [
  'fun-bunny',
  'fun-cat',
  'fun-dino',
  'fun-fox',
  'fun-frog',
  'fun-octopus',
  'fun-owl',
  'fun-panda',
  'fun-penguin',
  'fun-puppy',
  'fun-rocket',
  'fun-whale',
  'calm-bike',
  'calm-coffee',
  'calm-compass',
  'calm-leaf',
  'calm-moon',
  'calm-mountain',
  'calm-plant',
  'calm-sea',
  'nerd-d20',
  'nerd-gamepad',
  'nerd-robot',
  'nerd-atom',
  'nerd-wizard',
  'nerd-planet',
  'nerd-potion',
];

// Geometry in px. Bound to CSS variables on the host, so the SCSS uses the same numbers.
const TILE = 48; // side icon buttons
const GAP = 12; // space between tiles
const CENTER = 80; // the big preview; must match the hl-avatar "xl" size
const STEP = TILE + GAP;
const EDGE_SLACK = 4; // keeps focus outlines of the outermost tile inside the stage
const LETTER_KEY = '__letter';

interface Item {
  key: string;
  name: string | null;
}
interface Slot {
  key: string;
  name: string | null;
  /** Horizontal distance from the center, in px. */
  x: number;
  /** visible: shown · edge: invisible, fades in/out as it rotates through · far: parked off-screen */
  state: 'visible' | 'edge' | 'far';
  center: boolean;
}

/**
 * A ring of icons with the avatar preview in the middle:
 *   ‹  icon icon icon icon  (preview)  icon icon icon icon  ›
 * Selecting an icon, using the arrows, the arrow keys or swiping rotates the ring so the
 * chosen icon moves onto the preview. It never scrolls: icons that don't fit are hidden
 * until the ring rotates to them.
 */
@Component({
  selector: 'hl-icon-carousel',
  imports: [Icon, AvatarComponent],
  templateUrl: './icon-carousel.html',
  styleUrl: './icon-carousel.scss',
  host: {
    '[style.--tile.px]': 'tile',
    '[style.--center.px]': 'center',
  },
})
export class IconCarouselComponent {
  /** Two-way: the icon in the middle, or null for "show the first letter of the name". */
  readonly selected = model<string | null>(null);
  readonly icons = input<string[]>(DEFAULT_PROFILE_ICONS);
  /** Letter for the "no icon" option and the preview. */
  readonly letter = input('');
  /** The avatar color shown on the preview. */
  readonly color = input('#6366f1');
  /** Most icons shown on each side of the preview (fewer if the width is tight). */
  readonly maxVisible = input(4);

  readonly tile = TILE;
  readonly center = CENTER;

  private readonly stage = viewChild.required<ElementRef<HTMLElement>>('stage');
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly renderer = inject(Renderer2);
  private readonly stageWidth = signal(0);

  private readonly items = computed<Item[]>(() => [
    { key: LETTER_KEY, name: null },
    ...[...new Set(this.icons())].map((name) => ({ key: name, name })),
  ]);

  private readonly index = computed(() =>
    Math.max(
      0,
      this.items().findIndex((i) => i.name === this.selected()),
    ),
  );

  /** How many tiles fit on each side of the preview. */
  private readonly perSide = computed(() => {
    const fit = Math.floor((this.stageWidth() / 2 - CENTER / 2 - EDGE_SLACK) / STEP);
    const noDuplicates = Math.floor((this.items().length - 1) / 2);
    return Math.max(0, Math.min(this.maxVisible(), fit, noDuplicates));
  });

  protected readonly letterText = computed(() => this.letter() || 'A');
  protected readonly previewKeys = computed(() => [this.selected() ?? LETTER_KEY]);

  // Every item is always rendered in its original order, so the DOM never reorders and
  // the CSS transition can slide each tile to its new position.
  protected readonly slots = computed<Slot[]>(() => {
    const items = this.items();
    const n = items.length;
    const sel = this.index();
    const k = this.perSide();
    const half = Math.floor(n / 2);

    return items.map((item, i) => {
      const offset = ((i - sel + n + half) % n) - half; // signed distance around the ring
      const abs = Math.abs(offset);
      const state = abs <= k ? 'visible' : abs === k + 1 ? 'edge' : 'far';
      const reach = Math.min(abs, k + 1);
      const x = offset === 0 ? 0 : Math.sign(offset) * (CENTER / 2 + GAP + TILE / 2 + (reach - 1) * STEP);
      return { key: item.key, name: item.name, x, state, center: offset === 0 };
    });
  });

  constructor() {
    afterNextRender(() => {
      const el = this.stage().nativeElement;

      this.stageWidth.set(el.clientWidth);
      const resize = new ResizeObserver(([entry]) => this.stageWidth.set(entry.contentRect.width));
      resize.observe(el);

      const off = [
        this.renderer.listen(el, 'keydown', (e: KeyboardEvent) => this.onKeydown(e)),
        this.renderer.listen(el, 'pointerdown', (e: PointerEvent) => this.onPointerDown(e)),
        this.renderer.listen(el, 'pointermove', (e: PointerEvent) => this.onPointerMove(e)),
        this.renderer.listen(el, 'pointerup', (e: PointerEvent) => this.onPointerUp(e)),
        this.renderer.listen(el, 'pointercancel', () => this.onPointerCancel()),
      ];
      this.destroyRef.onDestroy(() => {
        resize.disconnect();
        off.forEach((fn) => fn());
      });
    });
  }

  /** Move the ring by n places (negative = back). */
  protected rotate(steps: number) {
    const items = this.items();
    const n = items.length;
    if (n < 2 || !steps) return;
    this.selected.set(items[(((this.index() + steps) % n) + n) % n].name);
  }

  protected choose(slot: Slot) {
    if (this.dragged) return; // the click that ends a swipe is not a selection
    if (!slot.center) this.selected.set(slot.name);
  }

  protected onKeydown(event: KeyboardEvent) {
    const direction =
      event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : event.key === 'ArrowRight' || event.key === 'ArrowDown'
          ? 1
          : 0;
    if (!direction) return;
    event.preventDefault();
    this.rotate(direction);
    // keep keyboard focus on whichever tile is now in the middle
    afterNextRender(() => this.stage().nativeElement.querySelector<HTMLElement>('.slot.center')?.focus(), {
      injector: this.injector,
    });
  }

  // ── Swipe / drag ────────────────────────────────────────────────
  private startX: number | null = null;
  private dragged = false;

  protected onPointerDown(event: PointerEvent) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    this.startX = event.clientX;
    this.dragged = false;
  }

  protected onPointerMove(event: PointerEvent) {
    if (this.startX === null || this.dragged) return;
    if (Math.abs(event.clientX - this.startX) > 8) {
      this.dragged = true;
      this.stage().nativeElement.setPointerCapture(event.pointerId);
    }
  }

  protected onPointerUp(event: PointerEvent) {
    if (this.startX === null) return;
    const dx = event.clientX - this.startX;
    this.startX = null;
    if (!this.dragged) return;
    // dragging left brings later icons to the middle; roughly one step per tile dragged
    let steps = Math.round(-dx / STEP);
    if (!steps) steps = dx < 0 ? 1 : -1;
    this.rotate(steps);
  }

  protected onPointerCancel() {
    this.startX = null;
  }
}

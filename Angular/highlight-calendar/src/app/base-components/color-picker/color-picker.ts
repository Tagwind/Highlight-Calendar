import {
  Component,
  DestroyRef,
  ElementRef,
  Renderer2,
  afterNextRender,
  computed,
  inject,
  model,
  signal,
  viewChild,
} from '@angular/core';

interface Hsv {
  h: number; // 0-360
  s: number; // 0-100
  v: number; // 0-100
}

@Component({
  selector: 'hl-color-picker',
  templateUrl: './color-picker.html',
  styleUrl: './color-picker.scss',
})
export class ColorPickerComponent {
  /** Two-way: [(value)]="color". Always a lowercase #rrggbb string. */
  readonly value = model<string>('#6366f1');

  protected readonly invalid = signal(false);

  private readonly renderer = inject(Renderer2);
  private readonly destroyRef = inject(DestroyRef);
  private readonly area = viewChild.required<ElementRef<HTMLElement>>('area');

  // Keep exact hsv while editing: a hex round-trip loses hue at black/white/gray and rounds the
  // thumb position. Re-derive from hex only when value changed from outside (preset, typed hex).
  private readonly editState = signal<(Hsv & { hex: string }) | null>(null);
  protected readonly hsv = computed<Hsv>(() => {
    const state = this.editState();
    return state && state.hex === this.value() ? state : hexToHsv(this.value());
  });
  protected readonly satText = computed(() => Math.round(this.hsv().s));
  protected readonly valueText = computed(
    () => `Saturation ${Math.round(this.hsv().s)}%, brightness ${Math.round(this.hsv().v)}%`,
  );

  constructor() {
    // Listeners live outside the template (pointer capture needs the element anyway)
    afterNextRender(() => {
      const el = this.area().nativeElement;
      let dragging = false;

      const moveTo = (e: PointerEvent) => {
        const rect = el.getBoundingClientRect();
        const s = clamp((e.clientX - rect.left) / rect.width) * 100;
        const v = (1 - clamp((e.clientY - rect.top) / rect.height)) * 100;
        this.setHsv({ h: this.hsv().h, s, v });
      };

      const stop = (e: PointerEvent) => {
        dragging = false;
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      };

      const offs = [
        this.renderer.listen(el, 'pointerdown', (e: PointerEvent) => {
          e.preventDefault(); // no text selection / scroll while dragging
          dragging = true;
          el.focus({ preventScroll: true });
          el.setPointerCapture(e.pointerId);
          moveTo(e);
        }),
        this.renderer.listen(el, 'pointermove', (e: PointerEvent) => {
          if (dragging) moveTo(e);
        }),
        this.renderer.listen(el, 'pointerup', stop),
        this.renderer.listen(el, 'pointercancel', stop),
        this.renderer.listen(el, 'keydown', (e: KeyboardEvent) => this.onKey(e)),
      ];
      this.destroyRef.onDestroy(() => offs.forEach((off) => off()));
    });
  }

  protected onHue(event: Event) {
    this.setHsv({ ...this.hsv(), h: +(event.target as HTMLInputElement).value });
  }

  protected onHex(event: Event) {
    const hex = normalizeHex((event.target as HTMLInputElement).value);
    if (hex) {
      this.value.set(hex);
      this.invalid.set(false);
    } else {
      this.invalid.set(true);
    }
  }

  protected resetHex(event: Event) {
    (event.target as HTMLInputElement).value = this.value();
    this.invalid.set(false);
  }

  private onKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 10 : 1;
    const { h, s, v } = this.hsv();
    switch (e.key) {
      case 'ArrowLeft':
        this.setHsv({ h, s: clamp(s - step, 0, 100), v });
        break;
      case 'ArrowRight':
        this.setHsv({ h, s: clamp(s + step, 0, 100), v });
        break;
      case 'ArrowUp':
        this.setHsv({ h, s, v: clamp(v + step, 0, 100) });
        break;
      case 'ArrowDown':
        this.setHsv({ h, s, v: clamp(v - step, 0, 100) });
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  private setHsv(next: Hsv) {
    const hex = hsvToHex(next.h, next.s, next.v);
    this.editState.set({ ...next, hex });
    this.value.set(hex);
    this.invalid.set(false);
  }
}

// ── colour helpers ───────────────────────────────────────────────
function clamp(n: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeHex(input: string): string | null {
  let v = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v))
    v = v
      .split('')
      .map((c) => c + c)
      .join('');
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : null;
}

function hexToHsv(hex: string): Hsv {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h: Math.round(h), s: max ? (d / max) * 100 : 0, v: max * 100 };
}

function hsvToHex(h: number, s: number, v: number): string {
  const sat = s / 100;
  const val = v / 100;
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    const c = val - val * sat * Math.max(0, Math.min(k, 4 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(5)}${f(3)}${f(1)}`;
}

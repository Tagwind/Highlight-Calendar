import { Component, computed, model, signal } from '@angular/core';

const LEFT = ['#ef4444', '#f97316', '#eab308', '#22c55e'];
const RIGHT = ['#3b82f6', '#8b5cf6', '#ec4899', '#64748b'];

@Component({
  selector: 'hl-color-picker',
  templateUrl: './color-picker.html',
  styleUrl: './color-picker.scss',
})
export class ColorPickerComponent {
  /** Two-way: [(value)]="color". Always a lowercase #rrggbb string. */
  readonly value = model<string>('#6366f1');

  protected readonly left = LEFT;
  protected readonly right = RIGHT;
  protected readonly customOpen = signal(false);
  protected readonly invalid = signal(false);

  protected readonly isPreset = computed(() => [...LEFT, ...RIGHT].includes(this.value()));
  protected readonly customActive = computed(() => this.customOpen() || !this.isPreset());
  // Keep the slider positions while dragging: a hex round-trip loses hue at
  // black/white/gray, which would make the thumbs jump. Re-derive only when
  // the value changed from outside (preset click, typed hex).
  private readonly sliderState = signal<{ h: number; s: number; l: number; hex: string } | null>(
    null,
  );
  protected readonly hsl = computed(() => {
    const state = this.sliderState();
    return state && state.hex === this.value() ? state : hexToHsl(this.value());
  });

  protected pick(color: string) {
    this.value.set(color);
    this.customOpen.set(false);
  }

  protected toggleCustom() {
    this.customOpen.update((o) => !o);
  }

  protected setHsl(part: 'h' | 's' | 'l', event: Event) {
    const next = { ...this.hsl(), [part]: +(event.target as HTMLInputElement).value };
    const hex = hslToHex(next.h, next.s, next.l);
    this.sliderState.set({ h: next.h, s: next.s, l: next.l, hex });
    this.value.set(hex);
    this.invalid.set(false);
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
}

// ── colour helpers ───────────────────────────────────────────────
function normalizeHex(input: string): string | null {
  let v = input.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(v))
    v = v
      .split('')
      .map((c) => c + c)
      .join('');
  return /^[0-9a-f]{6}$/i.test(v) ? `#${v.toLowerCase()}` : null;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt(hex.slice(1), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) h = ((b - r) / d + 2) * 60;
    else h = ((r - g) / d + 4) * 60;
  }
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lig = l / 100;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

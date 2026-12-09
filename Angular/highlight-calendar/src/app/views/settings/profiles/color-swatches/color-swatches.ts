import { Component, computed, model, signal } from '@angular/core';
import { Button } from '../../../../base-components/button/button';
import { ColorPickerComponent } from '../../../../base-components/color-picker/color-picker';
import { Drawer } from '../../../../base-components/drawer/drawer';

const LEFT = ['#ef4444', '#f97316', '#eab308', '#22c55e'];
const RIGHT = ['#3b82f6', '#8b5cf6', '#ec4899', '#64748b'];

@Component({
  selector: 'hl-color-swatches',
  imports: [Button, Drawer, ColorPickerComponent],
  templateUrl: './color-swatches.html',
  styleUrl: './color-swatches.scss',
})
export class ColorSwatchesComponent {
  /** Two-way: [(value)]="color". Always a lowercase #rrggbb string. */
  readonly value = model<string>('#6366f1');

  protected readonly left = LEFT;
  protected readonly right = RIGHT;
  protected readonly customOpen = signal(false);

  protected readonly isPreset = computed(() => [...LEFT, ...RIGHT].includes(this.value()));
  protected readonly customActive = computed(() => this.customOpen() || !this.isPreset());

  private original = '';
  private saved = false;

  protected pick(color: string) {
    this.value.set(color);
  }

  protected openCustom() {
    this.original = this.value();
    this.saved = false;
    this.customOpen.set(true);
  }

  protected save() {
    this.saved = true;
    this.customOpen.set(false);
  }

  // Fires for Save, Esc, the × and the backdrop
  protected onDrawerClosed() {
    if (!this.saved) this.value.set(this.original);
  }
}

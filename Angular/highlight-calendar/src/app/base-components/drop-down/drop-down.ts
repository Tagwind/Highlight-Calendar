import { booleanAttribute, Component, computed, ElementRef, inject, input, model, signal, viewChild } from '@angular/core';

export interface DropDownOption {
  value: string;
  label: string;
  icon?: string; // emoji or short text, as before
  disabled?: boolean;
}

@Component({
  imports: [],
  selector: 'hl-drop-down',
  styleUrl: './drop-down.scss',
  templateUrl: './drop-down.html',
  host: {
    '[class.hl-disabled]': 'disabled()',
    '(document:click)': 'onDocumentClick($event)',
  },
})
export class DropDown {
  options = input<DropDownOption[]>([]);
  placeholder = input('Select…');
  multiple = input(false, { transform: booleanAttribute });
  disabled = input(false, { transform: booleanAttribute });
  hover = input(false, { transform: booleanAttribute });
  value = model<string | string[] | null>(null);

  protected isOpen = signal(false);
  protected dropUp = signal(false);

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private triggerEl = viewChild.required<ElementRef<HTMLElement>>('trigger');
  private dropdownEl = viewChild.required<ElementRef<HTMLElement>>('dropdown');
  private hoverTimer?: ReturnType<typeof setTimeout>;
  private isTouch = window.matchMedia('(hover: none) and (pointer: coarse)').matches;

  // Selected values, ignoring any that no longer exist in options
  protected selected = computed(() => {
    const v = this.value();
    const valid = new Set(this.options().map(o => o.value));
    return (v == null ? [] : Array.isArray(v) ? v : [v]).filter(x => valid.has(x));
  });

  protected selectedOptions = computed(() => {
    const opts = this.options();
    return this.selected()
      .map(v => opts.find(o => o.value === v))
      .filter((o): o is DropDownOption => !!o);
  });

  protected label = computed(() => {
    const names = this.selectedOptions().map(o => o.label);
    if (names.length === 0) return null;
    if (!this.multiple() || names.length <= 2) return names.join(', ');
    return `${names[0]}, ${names[1]} +${names.length - 2} more`;
  });

  protected triggerIcon = computed(() =>
    this.multiple() ? undefined : this.selectedOptions()[0]?.icon);

  protected isSelected(v: string) { return this.selected().includes(v); }

  protected select(opt: DropDownOption) {
    if (opt.disabled) return;
    if (this.multiple()) {
      const cur = this.selected();
      this.value.set(cur.includes(opt.value) ? cur.filter(v => v !== opt.value) : [...cur, opt.value]);
    } else {
      this.value.set(opt.value);
      this.close();
    }
  }

  clear() { this.value.set(this.multiple() ? [] : null); }

  protected open() {
    if (this.isOpen() || this.disabled()) return;
    const triggerRect = this.triggerEl().nativeElement.getBoundingClientRect();
    const dropHeight = this.dropdownEl().nativeElement.offsetHeight;
    const spaceBelow = window.innerHeight - triggerRect.bottom;
    this.dropUp.set(spaceBelow < dropHeight + 8 && triggerRect.top > dropHeight + 8);
    this.isOpen.set(true);
  }
  protected close() { this.isOpen.set(false); }
  protected toggle() { this.isOpen() ? this.close() : this.open(); }

  protected onDocumentClick(e: MouseEvent) {
    if (!this.host.nativeElement.contains(e.target as Node)) this.close();
  }

  protected onMouseEnter() {
    if (!this.hover() || this.isTouch) return;
    clearTimeout(this.hoverTimer);
    this.open();
  }
  protected onMouseLeave() {
    if (!this.hover() || this.isTouch) return;
    this.hoverTimer = setTimeout(() => this.close(), 200);
  }

  protected onTriggerKeydown(e: KeyboardEvent) {
    switch (e.key) {
      case 'Enter': case ' ': e.preventDefault(); this.toggle(); break;
      case 'Escape': this.close(); break;
      case 'ArrowDown': e.preventDefault(); this.open(); this.optionEls()[0]?.focus(); break;
    }
  }

  protected onListKeydown(e: KeyboardEvent) {
    const items = this.optionEls();
    const active = document.activeElement as HTMLElement | null;
    const idx = active ? items.indexOf(active) : -1;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); items[Math.min(idx + 1, items.length - 1)]?.focus(); break;
      case 'ArrowUp':
        e.preventDefault();
        if (idx <= 0) this.triggerEl().nativeElement.focus(); else items[idx - 1].focus();
        break;
      case 'Enter': case ' ': e.preventDefault(); active?.click(); break;
      case 'Escape': this.close(); this.triggerEl().nativeElement.focus(); break;
    }
  }

  private optionEls() {
    return [...this.dropdownEl().nativeElement.querySelectorAll<HTMLElement>(
      '.hl-drop-down__option:not(.hl-drop-down__option--disabled)')];
  }
}

import {
  booleanAttribute,
  Component,
  computed,
  ElementRef,
  inject,
  input,
  model,
  output,
  viewChild,
} from '@angular/core';
import { Chip } from '../chip/chip';
import { Icon } from '../../icon';

export interface FabAction {
  id: string;
  icon: string;
  label: string;
  disabled?: boolean;
}
export type FabPosition = 'bottom-right' | 'bottom-left' | 'static';
export type FabSize = 'sm' | 'md';
export type FabVariant = 'accent' | 'surface';

/**
 * Floating action button.
 *   standard:    <hl-fab icon="plus" ariaLabel="Add" (pressed)="…" />
 *   extended:    <hl-fab icon="plus" label="Compose" (pressed)="…" />
 *   speed dial:  <hl-fab icon="plus" ariaLabel="Create" [actions]="actions" (actionPressed)="…" />
 * A label makes it extended; a non-empty actions list makes it a speed dial (the two combine).
 */
@Component({
  selector: 'hl-fab',
  imports: [Chip, Icon],
  templateUrl: './floating-action-button.html',
  styleUrl: './floating-action-button.scss',
  host: {
    '[attr.data-position]': 'position()',
    '[attr.data-size]': 'size()',
    '[attr.data-variant]': 'variant()',
    '[class.open]': 'expanded()',
    '(document:click)': 'onDocumentClick($event)',
    '(keydown.escape)': 'onEscape($event)',
  },
})
export class FloatingActionButton {
  /** Icon name registered with the icon service. */
  readonly icon = input('plus');
  /** Text next to the icon. Setting it makes the button an extended (pill) FAB. */
  readonly label = input('');
  /** Secondary actions. Non-empty turns the FAB into a speed dial. */
  readonly actions = input<FabAction[]>([]);
  /** Speed dial open state. Two-way: [(open)]. */
  readonly open = model(false);

  readonly position = input<FabPosition>('bottom-right');
  readonly size = input<FabSize>('md');
  readonly variant = input<FabVariant>('accent');
  /** Dim the page behind an open speed dial. */
  readonly mask = input(false, { transform: booleanAttribute });
  /** Turn the main icon 45° while open, so a "plus" becomes a "×". */
  readonly rotateOnOpen = input(true, { transform: booleanAttribute });
  readonly disabled = input(false, { transform: booleanAttribute });
  /** Required for the icon-only (standard) form. An extended FAB is named by its label. */
  readonly ariaLabel = input<string | null>(null);

  /** The main button was pressed (not emitted for a speed dial, which just opens). */
  readonly pressed = output<void>();
  /** A speed dial action was chosen; emits its id. */
  readonly actionPressed = output<string>();

  protected readonly isDial = computed(() => this.actions().length > 0);
  protected readonly expanded = computed(() => this.open() && this.isDial());
  protected readonly extended = computed(() => !!this.label());
  protected readonly iconSize = computed(() => (this.size() === 'sm' ? 18 : 24));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly mainBtn = viewChild.required<ElementRef<HTMLButtonElement>>('main');

  protected onMain() {
    if (this.isDial()) this.open.update((o) => !o);
    else this.pressed.emit();
  }

  protected choose(action: FabAction) {
    if (action.disabled) return;
    this.actionPressed.emit(action.id);
    this.close();
  }

  protected onDocumentClick(e: MouseEvent) {
    if (!this.expanded()) return;
    const outside = !e.composedPath().includes(this.host.nativeElement);
    const onScrim = (e.target as HTMLElement | null)?.classList.contains('scrim');
    if (outside || onScrim) this.open.set(false);
  }

  protected onEscape(e: Event) {
    if (!this.expanded()) return;
    e.preventDefault();
    e.stopPropagation(); // don't also close a dialog the FAB is inside
    this.close();
  }

  private close() {
    this.open.set(false);
    this.mainBtn().nativeElement.focus();
  }
}

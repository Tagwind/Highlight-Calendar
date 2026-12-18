import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { Dialog } from '../../base-components';
import { ListService } from '../../services';

/** The colors a list can have: strong enough for the name and circles, light enough tinted for the card. */
export const LIST_COLORS = [
  { value: '#7c3aed', name: 'Purple' },
  { value: '#ea580c', name: 'Orange' },
  { value: '#db2777', name: 'Pink' },
  { value: '#0d9488', name: 'Teal' },
  { value: '#dc2626', name: 'Red' },
  { value: '#d97706', name: 'Amber' },
  { value: '#65a30d', name: 'Green' },
  { value: '#2563eb', name: 'Blue' },
] as const;

/**
 * Dialog for making a new list: its name and color.
 *   <hl-list-form-dialog [(open)]="open" />
 */
@Component({
  selector: 'hl-list-form-dialog',
  imports: [Dialog],
  templateUrl: './list-form-dialog.html',
  styleUrl: './list-form-dialog.scss',
})
export class ListFormDialog {
  readonly open = model(false);

  private readonly lists = inject(ListService);

  protected readonly colors = LIST_COLORS;
  protected readonly name = signal('');
  protected readonly color = signal<string>(LIST_COLORS[0].value);

  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);
  protected readonly nameError = computed(() => this.submitted() && !this.name().trim());

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    this.name.set('');
    // A color no list has yet, so lists side by side look different
    const used = new Set(this.lists.lists.value().map((l) => l.color.toLowerCase()));
    this.color.set((LIST_COLORS.find((c) => !used.has(c.value)) ?? LIST_COLORS[0]).value);
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
  }

  protected async onSubmit(event: Event, nameInput: HTMLInputElement) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problem.set(null);
    if (this.nameError()) {
      nameInput.focus();
      return;
    }
    this.saving.set(true);
    try {
      await this.lists.create({ name: this.name().trim(), color: this.color() });
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The list could not be made.');
    } finally {
      this.saving.set(false);
    }
  }
}

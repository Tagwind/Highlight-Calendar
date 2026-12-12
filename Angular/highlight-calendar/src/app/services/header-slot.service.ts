import { Injectable, signal, TemplateRef } from '@angular/core';

/**
 * A spot in the header bar that a page can fill with its own controls, e.g. the calendar's view, filter and date
 * picker. The page keeps the controls in its own template; the header bar only draws them.
 */
@Injectable({ providedIn: 'root' })
export class HeaderSlot {
  readonly template = signal<TemplateRef<unknown> | null>(null);

  /** Puts `template` in the header's controls spot. Call the returned function to take it out again. */
  show(template: TemplateRef<unknown>): () => void {
    this.template.set(template);
    return () => {
      // Only clear our own: a page that loaded next may already have put its controls there
      if (this.template() === template) this.template.set(null);
    };
  }
}

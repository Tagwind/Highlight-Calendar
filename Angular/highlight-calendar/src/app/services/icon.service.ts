// icon.service.ts
import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class IconService {
  readonly icons = signal<Record<string, string>>({});

  constructor() {
    for (const name of ['chevron-left', 'chevron-right', 'trash', 'google']) {
      fetch(`icons/${name}.svg`)
        .then(r => r.text())
        .then(svg => this.icons.update(m => ({ ...m, [name]: svg })));
    }
  }
}
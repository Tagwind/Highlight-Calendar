import { Injectable, effect, signal } from '@angular/core';

export type Theme = 'light' | 'dark' | 'indigo';
const KEY = 'hl-theme'; // same key as the original Settings; '' means light

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.load());

  constructor() {
    effect(() => {
      const t = this.theme();
      document.documentElement.dataset['theme'] = t;
      try {
        localStorage.setItem(KEY, t === 'light' ? '' : t);
      } catch {}
    });
  }

  private load(): Theme {
    try {
      const saved = localStorage.getItem(KEY);
      return saved === 'dark' || saved === 'indigo' ? saved : 'light';
    } catch {
      return 'light';
    }
  }
}

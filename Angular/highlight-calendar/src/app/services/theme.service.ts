import { Injectable, effect, signal } from '@angular/core';

export type Theme = 'light' | 'dark' | 'indigo';

@Injectable({ providedIn: 'root' })
export class ThemeService {
  readonly theme = signal<Theme>(this.load());

  constructor() {
    effect(() => {
      const t = this.theme();
      document.documentElement.dataset['theme'] = t;
      try { localStorage.setItem('theme', t); } catch {}
    });
  }

  private load(): Theme {
    try { return (localStorage.getItem('theme') as Theme) || 'light'; } catch { return 'light'; }
  }
}
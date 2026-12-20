// icon.service.ts
import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class IconService {
  readonly icons = signal<Record<string, string>>({});

  constructor() {
    for (const name of [
      'chevron-left',
      'chevron-right',
      'chevron-down',
      'plus',
      'trash',
      'pencil',
      'google',
      'calendar',
      'clock',
      'home',
      'tasks',
      'rewards',
      'meals',
      'smart-home',
      'word-game',
      'lists',
      'sleep',
      'settings',
      'plus',
      'sunrise',
      'sun',
      'moon',
      'star',
      'spring',
      'fall',
      'winter',
      'pin',
      'bell',
      'camera',
      'link',
      'sparkles',
      'book',
      'timer',
      'play',
      'pause',
      'restart',
    ]) {
      fetch(`icons/${name}.svg`)
        .then((r) => r.text())
        .then((svg) => this.icons.update((m) => ({ ...m, [name]: svg })));
    }
    for (const name of [
      'bots1',
      'bots2',
      'bots3',
      'bots4',
      'bots5',
      'bots6',
      'bots7',
      'clay1',
      'clay2',
      'clay3',
      'clay4',
      'clay5',
      'skyline1',
      'skyline2',
      'skyline3',
      'skyline4',
      'skyline5',
      'sprout1',
      'sprout2',
      'sprout3',
      'sprout4',
      'sprout5',
    ]) {
      fetch(`icons/profile-icons/${name}.svg`)
        .then((r) => r.text())
        .then((svg) => this.icons.update((m) => ({ ...m, [name]: svg })));
    }
  }
}

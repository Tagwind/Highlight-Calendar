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
      'zoom-in',
      'zoom-out',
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
      'fun-bunny',
      'fun-cat',
      'fun-dino',
      'fun-fox',
      'fun-frog',
      'fun-octopus',
      'fun-owl',
      'fun-panda',
      'fun-penguin',
      'fun-puppy',
      'fun-rocket',
      'fun-whale',
      'calm-bike',
      'calm-coffee',
      'calm-compass',
      'calm-leaf',
      'calm-moon',
      'calm-mountain',
      'calm-plant',
      'calm-sea',
      'nerd-d20',
      'nerd-gamepad',
      'nerd-robot',
      'nerd-atom',
      'nerd-wizard',
      'nerd-planet',
      'nerd-potion',
    ]) {
      fetch(`icons/profile-icons/${name}.svg`)
        .then((r) => r.text())
        .then((svg) => this.icons.update((m) => ({ ...m, [name]: svg })));
    }
  }
}

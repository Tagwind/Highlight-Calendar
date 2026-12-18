import { Component, input, output } from '@angular/core';
import { LetterState } from '../../utils/word-game';

/** A letter a–z, or one of the two action keys. */
export type WordKey = string | 'enter' | 'backspace';

const ROWS: readonly (readonly WordKey[])[] = [
  [...'qwertyuiop'],
  [...'asdfghjkl'],
  ['enter', ...'zxcvbnm', 'backspace'],
];

/**
 * The on-screen keyboard for the word game, for the touch screen. Each letter key is colored by the best it has
 * done in a guess so far.
 *   <hl-word-keyboard [states]="keyStates()" [disabled]="over()" (pressed)="onKey($event)" />
 */
@Component({
  selector: 'hl-word-keyboard',
  templateUrl: './word-keyboard.html',
  styleUrl: './word-keyboard.scss',
})
export class WordKeyboard {
  /** How each letter has done so far; letters not tried yet are left out. */
  readonly states = input<ReadonlyMap<string, LetterState>>(new Map());
  readonly disabled = input(false);
  /** A letter key ('a'–'z'), 'enter' or 'backspace'. */
  readonly pressed = output<WordKey>();

  protected readonly rows = ROWS;

  protected label(key: WordKey): string {
    if (key === 'enter') return 'Enter';
    if (key === 'backspace') return 'Delete';
    const state = this.states().get(key);
    const what = { correct: 'in the right spot', present: 'in the word', absent: 'not in the word' };
    return state ? `${key}, ${what[state]}` : key;
  }
}

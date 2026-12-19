import { Component, computed, input } from '@angular/core';
import { WordGameRow } from '../../models';
import { LetterState } from '../../utils/word-game';

interface Cell {
  letter: string;
  /** Null until the row has been guessed. */
  state: LetterState | null;
}

interface Row {
  cells: Cell[];
  /** The row being typed into. */
  current: boolean;
}

const LABELS: Record<LetterState, string> = {
  correct: 'in the right spot',
  present: 'in the word, wrong spot',
  absent: 'not in the word',
};

/**
 * The word game's grid: one row per guess, each letter colored as the server scored it, then the row being typed
 * (while the game is on), then empty rows up to the number of guesses allowed. Rows flip over as they are guessed.
 *   <hl-word-board [rows]="game.rows" [length]="5" [maxGuesses]="6" [current]="'sl'" [typing]="true" />
 *   <hl-word-board ... [shake]="tick" />   shakes the row being typed whenever tick changes (and isn't 0)
 */
@Component({
  selector: 'hl-word-board',
  templateUrl: './word-board.html',
  styleUrl: './word-board.scss',
  host: { '[style.--letters]': 'length()', '[style.--rows]': 'maxGuesses()' },
})
export class WordBoard {
  readonly rows = input.required<readonly WordGameRow[]>();
  /** Letters in the word. */
  readonly length = input(5);
  readonly maxGuesses = input(6);
  /** What has been typed of the next guess. */
  readonly current = input('');
  /** The game is still on, so there is a row to type into. */
  readonly typing = input(true);
  /** Change it (to anything but 0) to shake the row being typed, e.g. for a word that isn't allowed. */
  readonly shake = input(0);

  protected readonly grid = computed<Row[]>(() => {
    const length = this.length();
    const blank = (letters = '') => Array.from({ length }, (_, i) => ({ letter: letters[i] ?? '', state: null }));
    const grid: Row[] = this.rows().map(({ guess, states }) => ({
      current: false,
      cells: [...guess].map((letter, i) => ({ letter, state: states[i] })),
    }));
    if (this.typing() && grid.length < this.maxGuesses()) grid.push({ current: true, cells: blank(this.current()) });
    while (grid.length < this.maxGuesses()) grid.push({ current: false, cells: blank() });
    return grid;
  });

  protected stateLabel(cell: Cell): string {
    return cell.state ? `${cell.letter}, ${LABELS[cell.state]}` : cell.letter;
  }
}

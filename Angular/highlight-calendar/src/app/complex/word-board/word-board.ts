import { Component, computed, input } from '@angular/core';
import { LetterState, MAX_GUESSES, scoreGuess, WORD_LENGTH } from '../../utils/word-game';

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

/**
 * The word game's grid: one row per guess, each letter colored by how it compares with the answer, then the row
 * being typed, then empty rows up to the number of guesses allowed. Rows flip over as they are guessed.
 *   <hl-word-board [guesses]="['crane']" [current]="'sl'" answer="slate" />
 *   <hl-word-board ... [shake]="tick" />   shakes the row being typed whenever tick changes (and isn't 0)
 */
@Component({
  selector: 'hl-word-board',
  templateUrl: './word-board.html',
  styleUrl: './word-board.scss',
})
export class WordBoard {
  readonly guesses = input.required<readonly string[]>();
  readonly answer = input.required<string>();
  /** What has been typed of the next guess. */
  readonly current = input('');
  /** Change it (to anything but 0) to shake the row being typed, e.g. for a word that isn't allowed. */
  readonly shake = input(0);

  protected readonly rows = computed<Row[]>(() => {
    const answer = this.answer();
    const rows: Row[] = this.guesses().map((guess) => {
      const states = scoreGuess(guess, answer);
      return { current: false, cells: [...guess].map((letter, i) => ({ letter, state: states[i] })) };
    });
    if (rows.length < MAX_GUESSES && !this.guesses().includes(answer)) {
      const typed = this.current();
      const cells = Array.from({ length: WORD_LENGTH }, (_, i) => ({ letter: typed[i] ?? '', state: null }));
      rows.push({ current: true, cells });
    }
    while (rows.length < MAX_GUESSES) {
      rows.push({ current: false, cells: Array.from({ length: WORD_LENGTH }, () => ({ letter: '', state: null })) });
    }
    return rows;
  });

  protected stateLabel(cell: Cell): string {
    if (!cell.state) return cell.letter;
    const what = { correct: 'in the right spot', present: 'in the word, wrong spot', absent: 'not in the word' };
    return `${cell.letter}, ${what[cell.state]}`;
  }
}

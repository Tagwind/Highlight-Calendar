import { Component, computed, input, output } from '@angular/core';
import { WordGame } from '../../models';

/**
 * How a finished Daily Word went: the word, solved or not, in how many tries, the stars it gave, and the streak.
 *   <hl-word-game-stats [game]="game" name="Emma" (done)="back()" />
 */
@Component({
  selector: 'hl-word-game-stats',
  templateUrl: './word-game-stats.html',
  styleUrl: './word-game-stats.scss',
})
export class WordGameStats {
  /** A game that is over (won or lost). */
  readonly game = input.required<WordGame>();
  /** Whose it is. */
  readonly name = input('');
  /** "Done" was tapped. */
  readonly done = output<void>();

  protected readonly won = computed(() => this.game().status === 'won');
  protected readonly tries = computed(() => this.game().rows.length);
}

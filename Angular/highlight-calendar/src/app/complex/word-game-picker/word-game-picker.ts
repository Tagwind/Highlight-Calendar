import { Component, input, output } from '@angular/core';
import { AvatarComponent, BadgeColor } from '../../base-components';
import { Profile, WordGameStatus } from '../../models';

/** A profile the Daily Word is turned on for, and how far they have got today (null: not started). */
export interface WordGamePlayer {
  profile: Profile;
  status: WordGameStatus | null;
}

const NEXT: Record<WordGameStatus | 'new', { hint: string; badge: string | null; color: BadgeColor }> = {
  new: { hint: 'Play', badge: null, color: 'accent' },
  playing: { hint: 'Keep going', badge: '…', color: 'warning' },
  won: { hint: 'Solved! See stats', badge: '✓', color: 'success' },
  lost: { hint: 'See stats', badge: '✓', color: 'neutral' },
};

/**
 * The Daily Word's "Who's playing?" screen: one big avatar per player. Picking one starts their game, picks it back
 * up, or (once today's is over) shows how it went.
 *   <hl-word-game-picker [players]="players()" (pick)="open($event)" />
 */
@Component({
  selector: 'hl-word-game-picker',
  imports: [AvatarComponent],
  templateUrl: './word-game-picker.html',
  styleUrl: './word-game-picker.scss',
})
export class WordGamePicker {
  readonly players = input.required<readonly WordGamePlayer[]>();
  /** The player picked, while their game loads: the others can't be picked meanwhile. */
  readonly busyId = input<number | null>(null);
  /** The profile id picked. */
  readonly pick = output<number>();

  protected stageOf(player: WordGamePlayer) {
    return NEXT[player.status ?? 'new'];
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }
}

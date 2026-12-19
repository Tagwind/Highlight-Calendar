import { LetterState } from '../utils/word-game';

/** How hard a player's words are: easy (3 letters), medium (4) or hard (5, the default). */
export type WordGameDifficulty = 'easy' | 'medium' | 'hard';

export const WORD_GAME_DIFFICULTIES: readonly { value: WordGameDifficulty; label: string }[] = [
  { value: 'easy', label: 'Easy (3 letters)' },
  { value: 'medium', label: 'Medium (4 letters)' },
  { value: 'hard', label: 'Hard (5 letters)' },
];

/** The most stars either star setting can give (the server's limit too). */
export const WORD_GAME_MAX_STARS = 20;

/** GET/PATCH /api/settings/word-game: the Daily Word, and who plays it. Everything is off on a new install. */
export interface WordGameSettings {
  /** The game as a whole: off hides it from the side nav. */
  enabled: boolean;
  /** Stars for solving it in win_within guesses or fewer (default 3). */
  stars_quick: number;
  /** Stars for solving it in more guesses than that (default 1). */
  stars_pass: number;
  win_within: number;
  /** Every profile. */
  profiles: WordGameProfileSettings[];
}

export interface WordGameProfileSettings {
  profile_id: number;
  /** Shown on the "Who's playing?" screen. */
  enabled: boolean;
  difficulty: WordGameDifficulty;
}

/** PATCH /api/settings/word-game: only what changes. */
export interface WordGameSettingsChange {
  enabled?: boolean;
  stars_quick?: number;
  stars_pass?: number;
  profiles?: ({ profile_id: number } & Partial<Omit<WordGameProfileSettings, 'profile_id'>>)[];
}

export type WordGameStatus = 'playing' | 'won' | 'lost';

/** GET /api/word-game/players: who can play today and how far each has got. */
export interface WordGamePlayers {
  enabled: boolean;
  /** YYYY-MM-DD, the server's today. */
  day: string;
  players: { profile_id: number; difficulty: WordGameDifficulty; status: WordGameStatus | null }[];
}

/** One guess, colored by the server. */
export interface WordGameRow {
  guess: string;
  states: LetterState[];
}

/** A profile's game today, as POST /api/word-game/play and /guess answer it. */
export interface WordGame {
  profile_id: number;
  day: string;
  /** The difficulty it was started at. */
  difficulty: WordGameDifficulty;
  /** Letters in the word. */
  length: number;
  max_guesses: number;
  rows: WordGameRow[];
  status: WordGameStatus;
  /** Stars it gave (none for a loss). */
  stars: number;
  /** The word, once the game is over; null until then. */
  answer: string | null;
  /** Days won in a row. */
  streak: number;
  /** Solving it in this many guesses or fewer gives stars_quick stars; later, stars_pass. */
  win_within: number;
  stars_quick: number;
  stars_pass: number;
}

/** How one letter of a guess compares with the answer. */
export type LetterState = 'correct' | 'present' | 'absent';

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

/** Day 0 of the daily puzzle; each day after it moves on one word. */
const FIRST_DAY = Date.UTC(2026, 0, 1);
const DAY_MS = 86_400_000;

/**
 * Marks each letter of `guess`: in the right spot (correct), in the word but elsewhere (present), or not (absent).
 * Repeated letters only count as often as the answer has them, exact matches first: guessing "sheep" for "spell"
 * marks the first e present and the second absent, since "spell" has one e.
 */
export function scoreGuess(guess: string, answer: string): LetterState[] {
  const states: LetterState[] = Array(guess.length).fill('absent');
  const left = new Map<string, number>(); // answer letters not matched exactly, still free for a 'present'
  for (let i = 0; i < guess.length; i++) {
    if (guess[i] === answer[i]) states[i] = 'correct';
    else left.set(answer[i], (left.get(answer[i]) ?? 0) + 1);
  }
  for (let i = 0; i < guess.length; i++) {
    const count = left.get(guess[i]) ?? 0;
    if (states[i] === 'correct' || !count) continue;
    states[i] = 'present';
    left.set(guess[i], count - 1);
  }
  return states;
}

const RANK: Record<LetterState, number> = { absent: 0, present: 1, correct: 2 };

/** The best each letter has done in any guess so far, for coloring the keyboard. Letters not tried yet are left out. */
export function keyStates(guesses: readonly string[], answer: string): Map<string, LetterState> {
  const best = new Map<string, LetterState>();
  for (const guess of guesses) {
    scoreGuess(guess, answer).forEach((state, i) => {
      const had = best.get(guess[i]);
      if (!had || RANK[state] > RANK[had]) best.set(guess[i], state);
    });
  }
  return best;
}

/** How many days `date` (its local calendar day) is after the first puzzle day. */
export function dayNumber(date: Date): number {
  return Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - FIRST_DAY) / DAY_MS);
}

/** The word for `date`'s puzzle: the same all day, for everyone, and the next word in the list tomorrow. */
export function dailyAnswer(date: Date, answers: readonly string[]): string {
  const n = answers.length;
  return answers[((dayNumber(date) % n) + n) % n];
}

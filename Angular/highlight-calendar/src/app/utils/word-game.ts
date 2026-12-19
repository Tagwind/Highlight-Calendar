/** How one letter of a guess compares with the answer (worked out by the server). */
export type LetterState = 'correct' | 'present' | 'absent';

const RANK: Record<LetterState, number> = { absent: 0, present: 1, correct: 2 };

/**
 * The best each letter has done in any guess so far, for coloring the keyboard. Letters not tried yet are left out.
 * Takes the guesses with their letters' states, as the server sends them.
 */
export function keyStates(rows: readonly { guess: string; states: readonly LetterState[] }[]) {
  const best = new Map<string, LetterState>();
  for (const { guess, states } of rows) {
    states.forEach((state, i) => {
      const had = best.get(guess[i]);
      if (!had || RANK[state] > RANK[had]) best.set(guess[i], state);
    });
  }
  return best as ReadonlyMap<string, LetterState>;
}

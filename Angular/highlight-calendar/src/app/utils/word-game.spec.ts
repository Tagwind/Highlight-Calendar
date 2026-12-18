import { ANSWERS } from '../views/word-game/answers';
import { dailyAnswer, dayNumber, keyStates, scoreGuess, WORD_LENGTH } from './word-game';

describe('scoreGuess', () => {
  it('marks letters in the right spot, in the word elsewhere, and not in the word', () => {
    expect(scoreGuess('crane', 'cater')).toEqual(['correct', 'present', 'present', 'absent', 'present']);
  });

  it('marks every letter correct for the answer itself', () => {
    expect(scoreGuess('apple', 'apple')).toEqual(Array(5).fill('correct'));
  });

  it('counts a repeated letter only as often as the answer has it', () => {
    // apple has one l: the first l of llama takes it, the second gets nothing; likewise the a's
    expect(scoreGuess('llama', 'apple')).toEqual(['present', 'absent', 'present', 'absent', 'absent']);
    // level has two e's: one is matched exactly, so only one of eerie's other two e's is present
    expect(scoreGuess('eerie', 'level')).toEqual(['present', 'correct', 'absent', 'absent', 'absent']);
  });

  it('lets an exact match take a repeated letter before an earlier misplaced one does', () => {
    // apple has one l, at index 3; the l of hello at index 3 is exact, so the l at index 2 is absent
    expect(scoreGuess('hello', 'apple')).toEqual(['absent', 'present', 'absent', 'correct', 'absent']);
  });
});

describe('keyStates', () => {
  it('keeps the best result each letter has had', () => {
    const states = keyStates(['stare', 'cater'], 'crane');
    expect(states.get('a')).toBe('correct'); // correct in stare, only present in cater
    expect(states.get('r')).toBe('present');
    expect(states.get('c')).toBe('correct');
    expect(states.get('s')).toBe('absent');
    expect(states.has('z')).toBe(false);
  });

  it('upgrades a letter but never downgrades it', () => {
    expect(keyStates(['cater', 'crane'], 'crane').get('a')).toBe('correct');
    expect(keyStates(['crane', 'cater'], 'crane').get('a')).toBe('correct');
  });
});

describe('dailyAnswer', () => {
  it('gives the same word all day and moves on at midnight', () => {
    const morning = new Date(2026, 11, 18, 0, 5);
    const night = new Date(2026, 11, 18, 23, 55);
    const tomorrow = new Date(2026, 11, 19, 0, 5);
    expect(dailyAnswer(morning, ANSWERS)).toBe(dailyAnswer(night, ANSWERS));
    expect(dayNumber(tomorrow)).toBe(dayNumber(morning) + 1);
    expect(dailyAnswer(tomorrow, ANSWERS)).not.toBe(dailyAnswer(morning, ANSWERS));
  });

  it('wraps around the list, also for days before the first', () => {
    const words = ['aaaaa', 'bbbbb', 'ccccc'];
    expect(dailyAnswer(new Date(2026, 0, 1), words)).toBe('aaaaa');
    expect(dailyAnswer(new Date(2026, 0, 4), words)).toBe('aaaaa');
    expect(dailyAnswer(new Date(2025, 11, 31), words)).toBe('ccccc');
  });
});

describe('ANSWERS', () => {
  it('holds only distinct, lowercase five-letter words', () => {
    expect(ANSWERS.every((w) => new RegExp(`^[a-z]{${WORD_LENGTH}}$`).test(w))).toBe(true);
    expect(new Set(ANSWERS).size).toBe(ANSWERS.length);
  });
});

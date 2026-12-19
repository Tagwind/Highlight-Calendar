import { keyStates } from './word-game';

describe('keyStates', () => {
  it('keeps the best result each letter has had, and leaves out letters not tried', () => {
    const states = keyStates([
      { guess: 'stare', states: ['absent', 'absent', 'correct', 'present', 'correct'] },
      { guess: 'cater', states: ['correct', 'present', 'absent', 'present', 'present'] },
    ]);
    expect(states.get('a')).toBe('correct'); // correct in stare, only present in cater
    expect(states.get('r')).toBe('present');
    expect(states.get('c')).toBe('correct');
    expect(states.get('s')).toBe('absent');
    expect(states.has('z')).toBe(false);
  });
});

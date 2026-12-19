import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WordGame } from '../../models';
import { WordGameStats } from './word-game-stats';

const GAME: WordGame = {
  profile_id: 1,
  day: '2026-12-18',
  difficulty: 'hard',
  length: 5,
  max_guesses: 6,
  rows: [
    { guess: 'cater', states: ['correct', 'present', 'absent', 'present', 'present'] },
    { guess: 'crane', states: ['correct', 'correct', 'correct', 'correct', 'correct'] },
  ],
  status: 'won',
  stars: 3,
  answer: 'crane',
  streak: 4,
  win_within: 3,
  stars_quick: 3,
  stars_pass: 1,
};

describe('WordGameStats', () => {
  let fixture: ComponentFixture<WordGameStats>;
  const text = () => (fixture.nativeElement as HTMLElement).textContent!.replace(/\s+/g, ' ');
  /** Each stat as "Label: value". */
  const stats = () =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('.stat')).map(
      (s) =>
        `${s.querySelector('dt')!.textContent!.trim()}: ${s.querySelector('dd')!.textContent!.replace(/\s+/g, ' ').trim()}`,
    );

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WordGameStats] }).compileComponents();
    fixture = TestBed.createComponent(WordGameStats);
  });

  it('shows the word, the result, the tries, the stars and the streak', async () => {
    fixture.componentRef.setInput('game', GAME);
    await fixture.whenStable();
    expect(text()).toContain('Solved!');
    expect(text()).toContain('The word was crane');
    expect(stats()).toEqual(['Result: Pass', 'Tries: 2 of 6', 'Stars: +3 ⭐', 'Streak: 4 days 🔥']);
    expect(text()).not.toContain('or fewer');
  });

  it('shows a miss, and how stars are earned', async () => {
    fixture.componentRef.setInput('game', {
      ...GAME,
      status: 'lost',
      stars: 0,
      streak: 0,
      rows: Array(6).fill(GAME.rows[0]),
    });
    await fixture.whenStable();
    expect(text()).toContain('Not this time');
    expect(stats()).toEqual(['Result: Fail', 'Tries: 6 of 6', 'Stars: 0', 'Streak: 0 days']);
    expect(text()).toContain('Solve it in 3 tries or fewer to earn 3 ⭐');
  });

  it('shows the stars for a slower win, and how to earn more', async () => {
    fixture.componentRef.setInput('game', { ...GAME, stars: 1, rows: Array(5).fill(GAME.rows[0]) });
    await fixture.whenStable();
    expect(stats()).toContain('Stars: +1 ⭐');
    expect(text()).toContain('Solve it in 3 tries or fewer to earn 3 ⭐');
  });

  it('says when it is done', () => {
    fixture.componentRef.setInput('game', GAME);
    fixture.detectChanges();
    let done = false;
    fixture.componentInstance.done.subscribe(() => (done = true));
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.stats__done')!.click();
    expect(done).toBe(true);
  });
});

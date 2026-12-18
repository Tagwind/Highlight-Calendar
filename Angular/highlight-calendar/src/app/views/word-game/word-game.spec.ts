import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastService } from '../../services';
import { toISO } from '../../utils/date-utils';
import { dailyAnswer } from '../../utils/word-game';
import { ANSWERS } from './answers';
import { WordGame } from './word-game';

const STORAGE_KEY = 'hl-word-game';

describe('WordGame', () => {
  let fixture: ComponentFixture<WordGame>;
  const answer = dailyAnswer(new Date(), ANSWERS);
  /** Real words that aren't today's answer. */
  const wrong = ANSWERS.filter((w) => w !== answer).slice(0, 6);

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const press = (key: string) =>
    el()
      .querySelector<HTMLButtonElement>(`.key[aria-label^="${key === 'enter' ? 'Enter' : key}"]`)!
      .click();
  const type = async (word: string) => {
    [...word].forEach(press);
    press('enter');
    await settle();
  };
  const rows = () =>
    Array.from(el().querySelectorAll('.row')).map((row) =>
      Array.from(row.querySelectorAll('.tile'))
        .map((t) => t.textContent!.trim())
        .join(''),
    );
  const status = () => el().querySelector('.game__status')!.textContent!.replace(/\s+/g, ' ').trim();

  async function start() {
    fixture = TestBed.createComponent(WordGame);
    await settle();
  }

  beforeEach(async () => {
    localStorage.clear();
    // The guess list: today's answer and the wrong words, but not 'zzzzz'
    vi.stubGlobal('fetch', () => Promise.resolve(new Response([answer, ...wrong].join('\n'))));
    await TestBed.configureTestingModule({ imports: [WordGame] }).compileComponents();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('starts with six empty rows', async () => {
    await start();
    expect(rows()).toEqual(['', '', '', '', '', '']);
    expect(status()).toContain('Guess the five-letter word');
  });

  it('types into the next row and takes letters back', async () => {
    await start();
    press('c');
    press('a');
    press('t');
    press('Delete');
    await settle();
    expect(rows()[0]).toBe('ca');
  });

  it('turns away a short guess and one not in the word list', async () => {
    await start();
    const toast = TestBed.inject(ToastService);
    await type('zz');
    expect(toast.items().at(-1)?.title).toBe('Not enough letters');
    [...'zzz'].forEach(press);
    press('enter');
    await settle();
    expect(toast.items().at(-1)?.title).toBe('Not in the word list');
    expect(el().querySelectorAll('.tile--absent')).toHaveLength(0);
  });

  it('colors a guess and its keys, and is solved by the answer', async () => {
    await start();
    await type(wrong[0]);
    expect(
      el().querySelectorAll('.row')[0].querySelectorAll('.tile--correct, .tile--present, .tile--absent'),
    ).toHaveLength(5);
    expect(el().querySelectorAll('.key--correct, .key--present, .key--absent').length).toBeGreaterThan(0);

    await type(answer);
    expect(el().querySelectorAll('.row')[1].querySelectorAll('.tile--correct')).toHaveLength(5);
    expect(status()).toContain('Solved in 2 of 6');
    expect(el().querySelector('hl-confetti')).not.toBeNull();
    expect(el().querySelector<HTMLButtonElement>('.key')!.disabled).toBe(true);
  });

  it('shows the answer after six wrong guesses', async () => {
    await start();
    for (const word of wrong) await type(word);
    expect(status()).toContain(`The word was ${answer}`);
  });

  it('takes guesses from a real keyboard', async () => {
    await start();
    for (const key of [...answer, 'Enter']) document.dispatchEvent(new KeyboardEvent('keydown', { key }));
    await settle();
    expect(status()).toContain('Solved in 1 of 6');
  });

  it("picks up today's guesses where they were left, without confetti again", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ day: toISO(new Date()), guesses: [wrong[0], answer] }));
    await start();
    expect(rows().slice(0, 2)).toEqual([wrong[0], answer]);
    expect(status()).toContain('Solved in 2 of 6');
    expect(el().querySelector('hl-confetti')).toBeNull();
  });

  it("forgets another day's guesses", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ day: '2000-01-01', guesses: [wrong[0]] }));
    await start();
    expect(rows()[0]).toBe('');
  });

  it('allows any five letters when the word list cannot be loaded', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')));
    await start();
    await type('zzzzz');
    expect(rows()[0]).toBe('zzzzz');
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WordGame as Game, WordGameStatus } from '../../models';
import { ToastService } from '../../services';
import { IDLE_MS, WordGame } from './word-game';

const profile = (id: number, name: string) => ({
  id,
  name,
  icon: null,
  color: '#3366ff',
  birth_date: null,
  calendar_ids: [],
  is_multiple: false,
  shared_calendar_ids: [],
  primary_calendar_ids: [],
});
const PROFILES = [profile(1, 'Emma'), profile(2, 'Jack'), profile(3, 'Mia')];

/** A stand-in for the server: each player's word, and the words it accepts. */
const WORDS: Record<number, string> = { 1: 'crane', 2: 'frog', 3: 'cat' };
const ALLOWED = new Set(['crane', 'cater', 'slate', 'frog', 'flag', 'cat', 'cot']);

function score(guess: string, answer: string) {
  return [...guess].map((g, i) => (g === answer[i] ? 'correct' : answer.includes(g) ? 'present' : 'absent'));
}

describe('WordGame', () => {
  let fixture: ComponentFixture<WordGame>;
  let enabled: boolean;
  let players: { profile_id: number; difficulty: string }[];
  let games: Map<number, { guesses: string[]; status: WordGameStatus }>;

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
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
  const pick = async (name: string) => {
    el().querySelector<HTMLButtonElement>(`hl-word-game-picker button[aria-label^="${name}"]`)!.click();
    await settle();
  };
  const rows = () =>
    Array.from(el().querySelectorAll('hl-word-board .row')).map((row) =>
      Array.from(row.querySelectorAll('.tile'))
        .map((t) => t.textContent!.trim())
        .join(''),
    );
  const text = () => el().textContent!.replace(/\s+/g, ' ');
  /** A stat's value on the stats card, by its label. */
  const stat = (label: string) =>
    Array.from(el().querySelectorAll('.stat'))
      .find((s) => s.querySelector('dt')!.textContent!.trim() === label)
      ?.querySelector('dd')!
      .textContent!.replace(/\s+/g, ' ')
      .trim();
  const lastToast = () => TestBed.inject(ToastService).items().at(-1)?.title;

  function view(pid: number): Game {
    const g = games.get(pid)!;
    const answer = WORDS[pid];
    return {
      profile_id: pid,
      day: '2026-12-18',
      difficulty: ({ 3: 'easy', 4: 'medium', 5: 'hard' } as const)[answer.length]!,
      length: answer.length,
      max_guesses: 6,
      rows: g.guesses.map((guess) => ({ guess, states: score(guess, answer) })) as Game['rows'],
      status: g.status,
      stars: g.status !== 'won' ? 0 : g.guesses.length <= 3 ? 3 : 1,
      answer: g.status === 'playing' ? null : answer,
      streak: g.status === 'won' ? 1 : 0,
      win_within: 3,
      stars_quick: 3,
      stars_pass: 1,
    };
  }

  async function start() {
    fixture = TestBed.createComponent(WordGame);
    await settle();
  }

  beforeEach(async () => {
    enabled = true;
    players = [
      { profile_id: 1, difficulty: 'hard' },
      { profile_id: 2, difficulty: 'medium' },
      { profile_id: 3, difficulty: 'easy' },
    ];
    games = new Map();
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(init.body as string) : {};
      if (url.startsWith('/api/profiles')) return Response.json(PROFILES);
      if (url.startsWith('/api/settings/word-game')) return Response.json({ enabled, profiles: [] });
      if (url.startsWith('/api/word-game/players')) {
        const list = enabled ? players.map((p) => ({ ...p, status: games.get(p.profile_id)?.status ?? null })) : [];
        return Response.json({ enabled, day: '2026-12-18', players: list });
      }
      if (url.startsWith('/api/word-game/play')) {
        if (!games.has(body.profile_id)) games.set(body.profile_id, { guesses: [], status: 'playing' });
        return Response.json(view(body.profile_id));
      }
      if (url.startsWith('/api/word-game/guess')) {
        const g = games.get(body.profile_id)!;
        if (!ALLOWED.has(body.guess)) return Response.json({ error: 'Not in the word list' }, { status: 400 });
        g.guesses.push(body.guess);
        if (body.guess === WORDS[body.profile_id]) g.status = 'won';
        else if (g.guesses.length >= 6) g.status = 'lost';
        return Response.json(view(body.profile_id));
      }
      return Response.json([]);
    });
    await TestBed.configureTestingModule({ imports: [WordGame] }).compileComponents();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens on who's playing: only the players it is turned on for", async () => {
    await start();
    expect(text()).toContain("Who's playing?");
    const names = Array.from(el().querySelectorAll('.player__name')).map((n) => n.textContent!.trim());
    expect(names).toEqual(['Emma', 'Jack', 'Mia']);
    expect(el().querySelector('hl-word-board')).toBeNull();
  });

  it('says so when it is turned off', async () => {
    enabled = false;
    await start();
    expect(text()).toContain('The Daily Word is turned off');
  });

  it('says so when nobody plays', async () => {
    players = [];
    await start();
    expect(text()).toContain('Nobody plays the Daily Word yet');
  });

  it("plays a player's game: colored guesses, stars for a quick win, then their stats", async () => {
    await start();
    await pick('Emma');
    expect(text()).toContain('Emma');
    expect(rows()).toHaveLength(6);

    await type('cater');
    expect(rows()[0]).toBe('cater');
    expect(el().querySelectorAll('hl-word-board .row')[0].querySelectorAll('.tile--correct')).toHaveLength(1);
    expect(el().querySelectorAll('.key--correct, .key--present, .key--absent').length).toBeGreaterThan(0);

    await type('crane');
    expect(text()).toContain('Solved in 2 of 6');
    expect(lastToast()).toBe('⭐ Emma earned 3 stars');
    expect(el().querySelector('hl-confetti')).not.toBeNull();
    // The keyboard makes way for the stats
    expect(el().querySelector('.key')).toBeNull();
    expect(text()).toContain('The word was crane');
    expect(stat('Stars')).toBe('+3 ⭐');
  });

  it('turns away a short guess and one not in the word list, without using a try', async () => {
    await start();
    await pick('Emma');
    await type('cr');
    expect(lastToast()).toBe('Not enough letters');
    press('Delete');
    press('Delete');
    await type('zzzzz');
    expect(lastToast()).toBe('Not in the word list');
    expect(rows()[0]).toBe('zzzzz'); // still being typed, not guessed
    expect(el().querySelectorAll('.tile--absent')).toHaveLength(0);
  });

  it("is locked once it's over: picking the player again shows their stats", async () => {
    games.set(1, { guesses: ['cater', 'slate', 'cater', 'slate', 'cater', 'slate'], status: 'lost' });
    await start();
    expect(el().querySelector('button[aria-label="Emma: See stats"]')).not.toBeNull();
    await pick('Emma');
    expect(text()).toContain('Not this time');
    expect(stat('Result')).toBe('Fail');
    expect(el().querySelector('.key')).toBeNull();
    expect(el().querySelector('hl-confetti')).toBeNull();

    el().querySelector<HTMLButtonElement>('.stats__done')!.click();
    await settle();
    expect(text()).toContain("Who's playing?");
  });

  it('gives each difficulty its word length, and the stars for a slower win', async () => {
    await start();
    await pick('Jack');
    expect(text()).toContain('Jack · Medium');
    expect(el().querySelector('hl-word-board .row')!.querySelectorAll('.tile')).toHaveLength(4);
    for (let i = 0; i < 4; i++) await type('flag');
    await type('frog');
    expect(text()).toContain('Solved in 5 of 6');
    expect(lastToast()).toBe('⭐ Jack earned 1 star');

    el().querySelector<HTMLButtonElement>('.stats__done')!.click();
    await settle();
    await pick('Mia');
    expect(text()).toContain('Mia · Easy');
    expect(el().querySelector('hl-word-board .row')!.querySelectorAll('.tile')).toHaveLength(3);
  });

  it('takes guesses from a real keyboard', async () => {
    await start();
    await pick('Emma');
    for (const key of [...'crane', 'Enter']) document.dispatchEvent(new KeyboardEvent('keydown', { key }));
    await settle();
    expect(text()).toContain('Solved in 1 of 6');
  });

  it("goes back to who's playing when left alone", async () => {
    await start();
    await pick('Emma');
    vi.useFakeTimers();
    press('c'); // starts the idle wait again, on the fake clock
    vi.advanceTimersByTime(IDLE_MS);
    vi.useRealTimers();
    await settle();
    expect(text()).toContain("Who's playing?");
  });
});

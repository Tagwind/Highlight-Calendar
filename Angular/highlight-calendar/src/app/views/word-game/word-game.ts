import { Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { Confetti } from '../../base-components';
import { WordBoard, WordKey, WordKeyboard } from '../../complex';
import { ToastService } from '../../services';
import { toISO } from '../../utils/date-utils';
import { dailyAnswer, keyStates, MAX_GUESSES, WORD_LENGTH } from '../../utils/word-game';
import { ANSWERS } from './answers';

/** Today's progress, kept so leaving the screen or reloading doesn't lose it. */
interface Saved {
  /** The day the guesses were for (YYYY-MM-DD); another day's are thrown away. */
  day: string;
  guesses: string[];
}

const STORAGE_KEY = 'hl-word-game';
/** The words allowed as guesses: the public-domain ENABLE word list, cut down to five-letter words. */
const GUESS_LIST_URL = 'words/guesses.txt';
const WIN_EMOJIS = ['🎉', '⭐', '🥳', '🔤'];
const WIN_WORDS = ['Genius!', 'Amazing!', 'Brilliant!', 'Great job!', 'Nice!', 'Phew!'];

/**
 * The daily word game: guess the day's five-letter word in six tries. Each guess colors its letters by whether they
 * are in the word and in the right spot. Everyone gets the same word on the same day, and a new one at midnight.
 * Typed on the on-screen keyboard or a real one.
 */
@Component({
  imports: [Confetti, WordBoard, WordKeyboard],
  selector: 'hl-word-game',
  styleUrl: './word-game.scss',
  templateUrl: './word-game.html',
  host: { '(document:keydown)': 'onKeydown($event)' },
})
export class WordGame {
  private readonly toast = inject(ToastService);

  private readonly day = signal(toISO(new Date()));
  protected readonly answer = computed(() => dailyAnswer(new Date(this.day() + 'T12:00:00'), ANSWERS));

  protected readonly guesses = signal<string[]>([]);
  protected readonly current = signal('');
  /** Bumped to shake the row being typed. */
  protected readonly shake = signal(0);

  protected readonly won = computed(() => this.guesses().includes(this.answer()));
  protected readonly lost = computed(() => !this.won() && this.guesses().length >= MAX_GUESSES);
  protected readonly over = computed(() => this.won() || this.lost());
  protected readonly keys = computed(() => keyStates(this.guesses(), this.answer()));
  protected readonly winWord = computed(() => WIN_WORDS[Math.min(this.guesses().length, WIN_WORDS.length) - 1]);
  protected readonly emojis = WIN_EMOJIS;
  /** Confetti only for a win just now, not every time the screen is opened after one. */
  protected readonly celebrate = signal(false);

  /** Null while loading, or if it couldn't be loaded: then any five letters are allowed, rather than none. */
  private allowed: Set<string> | null = null;

  constructor() {
    this.restore();
    void this.loadGuessList();

    effect(() => this.save({ day: this.day(), guesses: this.guesses() }));

    // The screen can stay open for days: start the new puzzle once the date changes
    const timer = setInterval(() => {
      const today = toISO(new Date());
      if (today === this.day()) return;
      this.day.set(today);
      this.guesses.set([]);
      this.current.set('');
      this.celebrate.set(false);
    }, 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected onKey(key: WordKey) {
    if (this.over()) return;
    if (key === 'enter') this.submit();
    else if (key === 'backspace') this.current.update((typed) => typed.slice(0, -1));
    else if (this.current().length < WORD_LENGTH) this.current.update((typed) => typed + key);
  }

  protected onKeydown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Leave typing in a dialog or field elsewhere on the page alone
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;

    const key = event.key.toLowerCase();
    if (key === 'enter') {
      // Enter on a focused on-screen key would also click it: only take it from the page itself
      if (target?.closest('button')) return;
      this.onKey('enter');
    } else if (key === 'backspace') this.onKey('backspace');
    else if (/^[a-z]$/.test(key)) this.onKey(key);
    else return;
    event.preventDefault();
  }

  private submit() {
    const guess = this.current();
    if (guess.length < WORD_LENGTH) return this.reject('Not enough letters');
    if (this.allowed && !this.allowed.has(guess) && !ANSWERS.includes(guess))
      return this.reject('Not in the word list');
    this.guesses.update((guesses) => [...guesses, guess]);
    this.current.set('');
    this.celebrate.set(this.won());
  }

  private reject(title: string) {
    this.shake.update((n) => n + 1);
    this.toast.show({ title, key: 'word-game', durationMs: 2000 });
  }

  private async loadGuessList() {
    try {
      const res = await fetch(GUESS_LIST_URL);
      if (!res.ok) return;
      const words = (await res.text()).split(/\s+/).filter((w) => /^[a-z]{5}$/.test(w));
      if (words.length) this.allowed = new Set(words);
    } catch {
      /* offline or missing: every five-letter guess is allowed instead */
    }
  }

  private restore() {
    try {
      const saved: Partial<Saved> = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
      if (saved.day === this.day() && Array.isArray(saved.guesses)) {
        this.guesses.set(saved.guesses.filter((g) => typeof g === 'string' && g.length === WORD_LENGTH));
      }
    } catch {
      /* storage blocked or damaged: start today's puzzle fresh */
    }
  }

  private save(saved: Saved) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    } catch {
      /* private mode or full: the game still works, it just won't survive a reload */
    }
  }
}

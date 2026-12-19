import { Component, computed, DestroyRef, inject, resource, signal } from '@angular/core';
import { AvatarComponent, Confetti } from '../../base-components';
import { WordBoard, WordGamePicker, WordGamePlayer, WordGameStats, WordKey, WordKeyboard } from '../../complex';
import { WORD_GAME_DIFFICULTIES, WordGame as Game, WordGameDifficulty } from '../../models';
import { ApiError, ProfileService, ToastService, WordGameService } from '../../services';
import { keyStates } from '../../utils/word-game';

const WIN_EMOJIS = ['🎉', '⭐', '🥳', '🔤'];
const WIN_WORDS = ['Genius!', 'Amazing!', 'Brilliant!', 'Great job!', 'Nice!', 'Phew!'];
/** A game left open this long goes back to "Who's playing?", so the next person doesn't see it. */
export const IDLE_MS = 2 * 60_000;

/**
 * The Daily Word. It opens on "Who's playing?": everyone it is turned on for (Settings › Daily Word). Each player
 * gets their own word each day, so nobody can give anyone else the answer, and plays it once: when it is over,
 * picking them again shows how it went instead. Solving it gives stars, more for three tries or fewer. The server
 * picks the words and checks the guesses; typed on the on-screen keyboard or a real one.
 */
@Component({
  imports: [AvatarComponent, Confetti, WordBoard, WordGamePicker, WordGameStats, WordKeyboard],
  selector: 'hl-word-game',
  styleUrl: './word-game.scss',
  templateUrl: './word-game.html',
  host: {
    '(document:keydown)': 'onKeydown($event)',
    '(document:pointerdown)': 'stillHere()',
  },
})
export class WordGame {
  private readonly service = inject(WordGameService);
  private readonly toast = inject(ToastService);
  private readonly profiles = inject(ProfileService).profiles;

  protected readonly enabled = this.service.enabled;
  protected readonly settingsLoaded = computed(() => !this.service.settings.isLoading());

  private readonly playerList = resource({
    loader: ({ abortSignal }) => this.service.players(abortSignal),
  });
  protected readonly playersLoaded = computed(() => this.playerList.hasValue() && this.profiles.hasValue());
  protected readonly players = computed<WordGamePlayer[]>(() => {
    if (!this.playersLoaded()) return [];
    const byId = new Map(this.profiles.value().map((p) => [p.id, p]));
    return (this.playerList.value()?.players ?? [])
      .filter((p) => byId.has(p.profile_id))
      .map((p) => ({ profile: byId.get(p.profile_id)!, status: p.status }));
  });

  /** The game open now; null shows "Who's playing?". */
  protected readonly game = signal<Game | null>(null);
  protected readonly player = computed(() => {
    const id = this.game()?.profile_id;
    return this.profiles.value().find((p) => p.id === id) ?? null;
  });
  /** The player being opened. */
  protected readonly busyId = signal<number | null>(null);
  /** A guess is on its way to the server. */
  protected readonly sending = signal(false);

  protected readonly current = signal('');
  /** Bumped to shake the row being typed. */
  protected readonly shake = signal(0);
  /** Confetti only for a win just now, not for looking back at one. */
  protected readonly celebrate = signal(false);
  protected readonly emojis = WIN_EMOJIS;

  protected readonly over = computed(() => !!this.game() && this.game()!.status !== 'playing');
  protected readonly keys = computed(() => keyStates(this.game()?.rows ?? []));
  protected readonly winWord = computed(() => WIN_WORDS[Math.min(this.game()?.rows.length ?? 1, WIN_WORDS.length) - 1]);

  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  /** "Easy", "Medium" or "Hard". */
  protected difficultyLabel(difficulty: WordGameDifficulty) {
    return (WORD_GAME_DIFFICULTIES.find((d) => d.value === difficulty)?.label ?? '').split(' ')[0];
  }

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearIdle());
  }

  protected async open(profileId: number) {
    if (this.busyId() !== null) return;
    this.busyId.set(profileId);
    try {
      const game = await this.service.play(profileId);
      this.current.set('');
      this.celebrate.set(false);
      this.game.set(game);
      this.stillHere();
    } catch (err) {
      this.complain(err);
      this.playerList.reload();
    } finally {
      this.busyId.set(null);
    }
  }

  /** Back to "Who's playing?", with everyone's progress fresh. */
  protected back() {
    this.clearIdle();
    this.game.set(null);
    this.current.set('');
    this.celebrate.set(false);
    this.playerList.reload();
  }

  protected onKey(key: WordKey) {
    const game = this.game();
    if (!game || this.over() || this.sending()) return;
    this.stillHere();
    if (key === 'enter') void this.submit(game);
    else if (key === 'backspace') this.current.update((typed) => typed.slice(0, -1));
    else if (this.current().length < game.length) this.current.update((typed) => typed + key);
  }

  protected onKeydown(event: KeyboardEvent) {
    if (!this.game() || event.ctrlKey || event.metaKey || event.altKey) return;
    // Leave typing in a dialog or field elsewhere on the page alone
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;

    const key = event.key.toLowerCase();
    if (key === 'enter') {
      // Enter on a focused button clicks it: only take it from the page itself
      if (target?.closest('button')) return;
      this.onKey('enter');
    } else if (key === 'backspace') this.onKey('backspace');
    else if (/^[a-z]$/.test(key)) this.onKey(key);
    else if (key === 'escape' && this.over()) this.back();
    else return;
    event.preventDefault();
  }

  /** Someone touched the screen or typed: keep the open game a while longer. */
  protected stillHere() {
    if (!this.game()) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => this.back(), IDLE_MS);
  }

  private async submit(game: Game) {
    const guess = this.current();
    if (guess.length < game.length) return this.reject('Not enough letters');
    this.sending.set(true);
    try {
      const next = await this.service.guess(game.profile_id, guess);
      this.game.set(next);
      this.current.set('');
      this.celebrate.set(next.status === 'won');
      if (next.stars) {
        const stars = `${next.stars} star${next.stars === 1 ? '' : 's'}`;
        this.toast.show({ title: `⭐ ${this.player()?.name ?? 'You'} earned ${stars}`, kind: 'success' });
      }
    } catch (err) {
      // A word that isn't allowed: try again. Anything else (over on another screen, turned off, a new day): start over
      if (err instanceof ApiError && err.status === 400) this.reject(err.message);
      else {
        this.complain(err);
        this.back();
      }
    } finally {
      this.sending.set(false);
    }
  }

  private reject(title: string) {
    this.shake.update((n) => n + 1);
    this.toast.show({ title, key: 'word-game', durationMs: 2000 });
  }

  /** Shows what went wrong, unless the app already has (the server couldn't be reached). */
  private complain(err: unknown) {
    if (err instanceof ApiError && err.reported) return;
    this.toast.show({ title: err instanceof Error ? err.message : 'Something went wrong', kind: 'error' });
  }

  private clearIdle() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }
}

import { computed, inject, Injectable, resource } from '@angular/core';
import { WordGame, WordGamePlayers, WordGameSettings, WordGameSettingsChange } from '../models';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { RewardService } from './reward.service';
import { TaskService } from './task.service';

const OFF: WordGameSettings = { enabled: false, stars_quick: 3, stars_pass: 1, win_within: 3, profiles: [] };

/**
 * The Daily Word: its settings, and playing it. The server picks each profile's word, checks the guesses and keeps
 * the games, so the word never reaches the screen before the game is over.
 */
@Injectable({ providedIn: 'root' })
export class WordGameService {
  private readonly api = inject(ApiClient);
  private readonly rewards = inject(RewardService);
  private readonly tasks = inject(TaskService);

  readonly settings = resource({
    loader: async ({ abortSignal }) => {
      const saved = await this.api.get<Partial<WordGameSettings>>('/api/settings/word-game', { signal: abortSignal });
      return { ...OFF, ...saved, enabled: saved.enabled === true, profiles: saved.profiles ?? [] };
    },
    defaultValue: OFF,
  });
  /** The game is turned on (it is off until the settings say otherwise). */
  readonly enabled = computed(() => this.settings.value().enabled);

  constructor() {
    inject(LiveUpdatesService).on(['word_game', 'profiles'], () => this.settings.reload());
  }

  /** Saves a change, showing it straight away; on failure the saved settings come back and it rejects. */
  async updateSettings(change: WordGameSettingsChange): Promise<void> {
    const before = this.settings.value();
    const edits = new Map((change.profiles ?? []).map((p) => [p.profile_id, p]));
    this.settings.set({
      ...before,
      enabled: change.enabled ?? before.enabled,
      stars_quick: change.stars_quick ?? before.stars_quick,
      stars_pass: change.stars_pass ?? before.stars_pass,
      profiles: before.profiles.map((p) => ({ ...p, ...edits.get(p.profile_id) })),
    });
    try {
      this.settings.set(await this.api.send<WordGameSettings>('PATCH', '/api/settings/word-game', change));
    } catch (err) {
      this.settings.reload();
      throw err;
    }
  }

  /** Who can play today, and how far each has got. */
  players(signal?: AbortSignal): Promise<WordGamePlayers> {
    return this.api.get<WordGamePlayers>('/api/word-game/players', { signal });
  }

  /** Starts the profile's game for today, or picks it back up (also once it is over, to see how it went). */
  play(profileId: number): Promise<WordGame> {
    return this.api.send<WordGame>('POST', '/api/word-game/play', { profile_id: profileId });
  }

  /**
   * Adds a guess. Rejects with the server's reason when it isn't allowed ("Not in the word list"), without using a
   * try. A win that gives stars refreshes the rewards and task screens' star counts.
   */
  async guess(profileId: number, guess: string): Promise<WordGame> {
    const game = await this.api.send<WordGame>('POST', '/api/word-game/guess', { profile_id: profileId, guess });
    if (game.stars) {
      this.rewards.boards.reload();
      this.tasks.boards.reload();
    }
    return game;
  }
}

import { inject, Injectable, resource } from '@angular/core';
import {
  GiveStarsInput,
  GiveStarsResult,
  NewRewardInput,
  RedeemResult,
  Reward,
  RewardBoard,
  RewardSettings,
  UpdateRewardInput,
} from '../models';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';
import { TaskService } from './task.service';

@Injectable({ providedIn: 'root' })
export class RewardService {
  private readonly api = inject(ApiClient);
  private readonly tasks = inject(TaskService);

  /** Every profile's stars and rewards. */
  readonly boards = resource({
    loader: ({ abortSignal }) => this.api.get<RewardBoard[]>('/api/rewards', { signal: abortSignal }),
    defaultValue: [],
  });

  constructor() {
    // Stars are earned by tasks and the word game, and spent here
    inject(LiveUpdatesService).on(['rewards', 'tasks', 'word_game', 'profiles'], () => this.boards.reload());
  }

  /** Makes a separate reward for each chosen profile. */
  async create(input: NewRewardInput): Promise<void> {
    await this.api.send('POST', '/api/rewards', input);
    this.boards.reload();
  }

  get(id: number): Promise<Reward> {
    return this.api.get<Reward>(`/api/rewards/${id}`);
  }

  async update(id: number, input: UpdateRewardInput): Promise<void> {
    await this.api.send('PUT', `/api/rewards/${id}`, input);
    this.boards.reload();
  }

  async remove(id: number): Promise<void> {
    await this.api.send('DELETE', `/api/rewards/${id}`);
    this.boards.reload();
  }

  /**
   * Spends the reward's stars. The board shows it redeemed and the stars gone as soon as the server agrees; the
   * task screen's star counts are refreshed too.
   */
  async redeem(reward: Reward): Promise<RedeemResult> {
    const result = await this.api.send<RedeemResult>('POST', `/api/rewards/${reward.id}/redeem`);
    this.boards.set(
      this.boards.value().map((b) =>
        b.profile_id !== reward.profile_id
          ? b
          : {
              ...b,
              stars: result.stars,
              rewards: b.rewards.map((r) => (r.id === reward.id ? { ...r, redeemed_at: result.redeemed_at } : r)),
            },
      ),
    );
    this.tasks.boards.reload();
    return result;
  }

  /**
   * Gives stars to profiles by hand, or takes them away (a negative amount). Rejects with the server's reason when
   * someone hasn't enough to take away. The rewards and task screens' star counts are refreshed.
   */
  async giveStars(input: GiveStarsInput): Promise<GiveStarsResult> {
    const result = await this.api.send<GiveStarsResult>('POST', '/api/stars', input);
    this.boards.reload();
    this.tasks.boards.reload();
    return result;
  }

  // ── Who is emailed ───────────────────────────────────────────
  getSettings(): Promise<RewardSettings> {
    return this.api.get<RewardSettings>('/api/settings/rewards');
  }

  /** Saves the addresses (comma-separated, '' for none). Rejects with the server's reason if one isn't valid. */
  saveEmail(email: string): Promise<RewardSettings> {
    return this.api.send<RewardSettings>('PATCH', '/api/settings/rewards', { email });
  }

  /** Sends a test email to the saved addresses now. Rejects with what went wrong. */
  async sendTestEmail(): Promise<void> {
    await this.api.send('POST', '/api/settings/rewards/test-email');
  }
}

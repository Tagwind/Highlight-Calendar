import { Component, computed, inject, signal } from '@angular/core';
import { AvatarComponent, FloatingActionButton } from '../../base-components';
import { RewardFormDialog } from '../../complex/reward-form-dialog/reward-form-dialog';
import { Icon } from '../../icon';
import { Profile, Reward } from '../../models';
import { ProfileService, RewardService } from '../../services';

/** One profile's rewards still being saved up for, under their name and stars. */
interface RewardGroup {
  profile: Profile;
  stars: number;
  rewards: Reward[];
}

/**
 * The companion app's reward list: every reward not yet redeemed, by profile. Tapping one opens it in the reward form
 * to change or delete it. This is the only place rewards are edited; the big screen adds and redeems them. Redeemed
 * rewards are read only, so they aren't listed.
 */
@Component({
  imports: [AvatarComponent, FloatingActionButton, Icon, RewardFormDialog],
  selector: 'hl-companion-rewards',
  styleUrl: './companion-rewards.scss',
  templateUrl: './companion-rewards.html',
})
export class CompanionRewards {
  private readonly rewards = inject(RewardService);
  private readonly profiles = inject(ProfileService).profiles.value;

  protected readonly loaded = computed(() => this.rewards.boards.hasValue() && !this.rewards.boards.isLoading());
  protected readonly error = computed(() => {
    const err = this.rewards.boards.error();
    return err ? err.message || 'The rewards could not be loaded.' : null;
  });

  protected readonly formOpen = signal(false);
  /** The reward open in the form, or null when it is adding one. */
  protected readonly editId = signal<number | null>(null);

  protected readonly groups = computed<RewardGroup[]>(() => {
    const boards = new Map(this.rewards.boards.value().map((b) => [b.profile_id, b]));
    return this.profiles()
      .map((profile) => {
        const board = boards.get(profile.id);
        return {
          profile,
          stars: board?.stars ?? 0,
          rewards: (board?.rewards ?? []).filter((r) => !r.redeemed_at),
        };
      })
      .filter((g) => g.rewards.length);
  });

  constructor() {
    // Stars and rewards may have changed on the big screen since they were last loaded
    this.rewards.boards.reload();
  }

  protected edit(reward: Reward) {
    this.editId.set(reward.id);
    this.formOpen.set(true);
  }

  protected add() {
    this.editId.set(null);
    this.formOpen.set(true);
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }
}

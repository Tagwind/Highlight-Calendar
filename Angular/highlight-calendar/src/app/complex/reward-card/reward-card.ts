import { Component, computed, input, output, signal } from '@angular/core';
import { AvatarComponent } from '../../base-components';
import { Icon } from '../../icon';
import { Profile, Reward, RewardBoard } from '../../models';

/**
 * One profile on the rewards screen: avatar, name and stars at the top, then the rewards they are saving up for,
 * each with a bar of how far along they are. A reward they have enough stars for gets a big Redeem button. Redeemed
 * rewards move to a list of their own under the others and can't be changed. Tapping a reward there are enough stars
 * for redeems it too; rewards are edited only in the companion app.
 *   <hl-reward-card [profile]="p" [board]="board" (redeem)="…" />
 */
@Component({
  selector: 'hl-reward-card',
  imports: [AvatarComponent, Icon],
  templateUrl: './reward-card.html',
  styleUrl: './reward-card.scss',
  // The profile's color drives every tint on the card
  host: { '[style.--tone]': 'profile().color' },
})
export class RewardCard {
  readonly profile = input.required<Pick<Profile, 'id' | 'name' | 'color' | 'icon'>>();
  /** This profile's stars and rewards. Null until it has loaded. */
  readonly board = input<RewardBoard | null>(null);
  /** The reward being redeemed right now, if it is one of these: its button shows it is busy. */
  readonly busyId = input<number | null>(null);
  /** Redeem, or the reward itself, was pressed on a reward there are enough stars for. */
  readonly redeem = output<Reward>();

  protected readonly stars = computed(() => this.board()?.stars ?? 0);
  protected readonly open = computed(() => (this.board()?.rewards ?? []).filter((r) => !r.redeemed_at));
  protected readonly redeemed = computed(() => (this.board()?.rewards ?? []).filter((r) => !!r.redeemed_at));
  /** Whether the redeemed list is open. */
  protected readonly redeemedOpen = signal(true);

  protected canRedeem(reward: Reward): boolean {
    return this.stars() >= reward.stars;
  }

  /** How full the reward's bar is, 0 to 100. */
  protected percent(reward: Reward): number {
    return Math.min(100, (Math.max(0, this.stars()) / reward.stars) * 100);
  }

  /** "12 / 20" on the bar. */
  protected progressText(reward: Reward): string {
    return `${Math.min(Math.max(0, this.stars()), reward.stars)} / ${reward.stars}`;
  }

  /** "Dec 17" for when a reward was redeemed. */
  protected redeemedOn(reward: Reward): string {
    return reward.redeemed_at
      ? new Date(reward.redeemed_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : '';
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }
}

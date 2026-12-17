import { Component, computed, DestroyRef, effect, ElementRef, inject, signal, viewChild } from '@angular/core';
import { Confetti, FloatingActionButton } from '../../base-components';
import { RewardCard, RewardFormDialog } from '../../complex';
import { Profile, Reward } from '../../models';
import { AppSettingsService, ConfirmService, ProfileService, RewardService, ToastService } from '../../services';

/** What the celebration shows. */
interface Party {
  name: string;
  reward: Reward;
  emailed: boolean;
}

/** Thrown with the confetti, along with the reward's own emoji. */
const PARTY_EMOJIS = ['🎉', '⭐', '🥳', '🎊', '🌟'];

/**
 * One card per profile, side by side like the task screen (in the same order): their stars, and the rewards they
 * are saving up for. Redeeming one asks first, then celebrates with confetti over the whole screen.
 */
@Component({
  imports: [Confetti, FloatingActionButton, RewardCard, RewardFormDialog],
  selector: 'hl-rewards',
  styleUrl: './rewards.scss',
  templateUrl: './rewards.html',
})
export class Rewards {
  private readonly rewards = inject(RewardService);
  private readonly appSettings = inject(AppSettingsService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly profileService = inject(ProfileService);
  protected readonly profiles = this.profileService.profiles.value;
  protected readonly loaded = computed(() => this.profileService.profiles.hasValue());

  private readonly boardById = computed(() => new Map(this.rewards.boards.value().map((b) => [b.profile_id, b])));

  /** The profiles in the order their lists are on the task screen; ones not in it yet go last. */
  protected readonly ordered = computed<Profile[]>(() => {
    const rank = new Map(this.appSettings.taskBoardOrder().map((id, index) => [id, index]));
    return [...this.profiles()].sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  });

  protected boardFor(profileId: number) {
    return this.boardById().get(profileId) ?? null;
  }

  protected readonly formOpen = signal(false);
  /** The reward being edited, or null when the form is making a new one. */
  protected readonly editId = signal<number | null>(null);
  /** The reward being redeemed right now. */
  protected readonly busyId = signal<number | null>(null);

  protected readonly party = signal<Party | null>(null);
  protected readonly partyEmojis = computed(() => {
    const own = this.party()?.reward.emoji;
    return own ? [own, ...PARTY_EMOJIS] : PARTY_EMOJIS;
  });
  private readonly yay = viewChild<ElementRef<HTMLButtonElement>>('yay');

  constructor() {
    // Stars may have changed on the task screen since the rewards were last loaded
    this.rewards.boards.reload();
    // The celebration's button takes the focus, so Enter or Space closes it too
    effect(() => this.yay()?.nativeElement.focus());
    inject(DestroyRef).onDestroy(() => this.party.set(null));
  }

  protected addReward() {
    this.editId.set(null);
    this.formOpen.set(true);
  }

  protected editReward(reward: Reward) {
    this.editId.set(reward.id);
    this.formOpen.set(true);
  }

  protected async redeem(reward: Reward) {
    if (this.busyId() !== null) return;
    const profile = this.profiles().find((p) => p.id === reward.profile_id);
    const name = profile?.name ?? 'This profile';
    const stars = this.boardFor(reward.profile_id)?.stars ?? 0;
    const sure = await this.confirm.ask({
      title: `Redeem ${reward.emoji ? reward.emoji + ' ' : ''}${reward.title}?`,
      message: `This spends ${reward.stars} of ${name}’s ${stars} stars.`,
      confirmLabel: 'Redeem',
    });
    if (!sure) return;

    this.busyId.set(reward.id);
    try {
      const result = await this.rewards.redeem(reward);
      this.party.set({ name, reward, emailed: result.emailed });
    } catch (err) {
      this.toast.show({
        title: 'Could not redeem it',
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
    } finally {
      this.busyId.set(null);
    }
  }

  protected endParty() {
    this.party.set(null);
  }

  /** A tap on the dimmed area around the card (not on the card) closes the celebration. */
  protected onBackdrop(event: MouseEvent) {
    if (event.target === event.currentTarget) this.endParty();
  }
}

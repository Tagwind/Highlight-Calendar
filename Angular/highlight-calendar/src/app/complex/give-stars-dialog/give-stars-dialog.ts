import { Component, computed, effect, inject, model, signal, untracked } from '@angular/core';
import { AvatarComponent, Dialog } from '../../base-components';
import { Icon } from '../../icon';
import { ProfileService, RewardService, ToastService } from '../../services';

/** The most stars given or taken away at once (the server's limit too). */
export const MAX_GIFT_STARS = 999;
/** Amounts a tap away, so a number needn't be typed on a phone. */
const QUICK_AMOUNTS = [1, 2, 5, 10];

type Mode = 'give' | 'take';

/**
 * Dialog for giving stars to profiles by hand (a bonus for something that isn't a task), or taking some away to fix
 * a mistake. Shows each profile's stars now, so it is clear who has how many.
 *   <hl-give-stars-dialog [(open)]="open" />
 */
@Component({
  selector: 'hl-give-stars-dialog',
  imports: [AvatarComponent, Dialog, Icon],
  templateUrl: './give-stars-dialog.html',
  styleUrl: './give-stars-dialog.scss',
})
export class GiveStarsDialog {
  readonly open = model(false);

  private readonly profileService = inject(ProfileService);
  private readonly rewards = inject(RewardService);
  private readonly toast = inject(ToastService);

  protected readonly profiles = this.profileService.profiles.value;
  protected readonly quickAmounts = QUICK_AMOUNTS;
  protected readonly maxStars = MAX_GIFT_STARS;

  protected readonly mode = signal<Mode>('give');
  /** Kept as text while typing; checked when saving. */
  protected readonly amount = signal('1');
  protected readonly profileIds = signal<number[]>([]);

  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);

  private readonly starsById = computed(() => new Map(this.rewards.boards.value().map((b) => [b.profile_id, b.stars])));

  /** The amount as a number, or null while it isn't a whole number in range. */
  private readonly count = computed(() => {
    const n = Number(this.amount());
    return this.amount().trim() !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_GIFT_STARS ? n : null;
  });

  protected readonly amountError = computed(() => this.submitted() && this.count() === null);
  protected readonly profilesError = computed(() => this.submitted() && !this.profileIds().length);

  protected readonly allPicked = computed(
    () => this.profiles().length > 0 && this.profiles().every((p) => this.profileIds().includes(p.id)),
  );

  /** "Give 5 stars" / "Take away 1 star" on the button. */
  protected readonly actionLabel = computed(() => {
    const n = this.count() ?? 0;
    const stars = `${n} star${n === 1 ? '' : 's'}`;
    return this.mode() === 'give' ? `Give ${stars}` : `Take away ${stars}`;
  });

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    this.mode.set('give');
    this.amount.set('1');
    // With just one profile there is no one else to pick
    this.profileIds.set(this.profiles().length === 1 ? [this.profiles()[0].id] : []);
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
    this.profileService.profiles.reload();
    // Fresh counts: stars may have been earned on the calendar since they were loaded
    this.rewards.boards.reload();
  }

  protected starsOf(profileId: number): number {
    return this.starsById().get(profileId) ?? 0;
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected toggleProfile(id: number) {
    this.problem.set(null);
    this.profileIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  protected toggleAll() {
    this.problem.set(null);
    this.profileIds.set(this.allPicked() ? [] : this.profiles().map((p) => p.id));
  }

  protected setMode(mode: Mode) {
    this.mode.set(mode);
    this.problem.set(null);
  }

  protected setAmount(value: string) {
    this.amount.set(value);
    this.problem.set(null);
  }

  /** The − and + buttons. */
  protected step(by: number) {
    const next = Math.min(Math.max((this.count() ?? 0) + by, 1), MAX_GIFT_STARS);
    this.setAmount(String(next));
  }

  protected async onSubmit(event: Event) {
    event.preventDefault();
    if (this.saving()) return;
    this.submitted.set(true);
    this.problem.set(null);
    const n = this.count();
    if (n === null || this.profilesError()) return;

    const ids = this.profileIds();
    const give = this.mode() === 'give';
    this.saving.set(true);
    try {
      await this.rewards.giveStars({ profile_ids: ids, amount: give ? n : -n });
      const names = this.profiles()
        .filter((p) => ids.includes(p.id))
        .map((p) => p.name);
      const stars = `${n} star${n === 1 ? '' : 's'}`;
      this.toast.show({
        title: give ? `⭐ Gave ${stars} to ${joinNames(names)}` : `Took ${stars} from ${joinNames(names)}`,
        kind: 'success',
      });
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The stars could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }
}

/** "Emma", "Emma and Jack", "Emma, Jack and Mia". */
function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

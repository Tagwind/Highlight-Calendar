import { Component, computed, effect, inject, input, model, signal, untracked } from '@angular/core';
import { AvatarComponent, Dialog, EmojiPicker, PinDialog } from '../../base-components';
import { Icon } from '../../icon';
import { Reward } from '../../models';
import { AppSettingsService, ConfirmService, ProfileService, RewardService } from '../../services';

export const MAX_REWARD_STARS = 9999;
/** Common rewards, so an emoji can be picked without typing one on a touch screen. */
const QUICK_EMOJI = ['🍦', '🍕', '🍪', '🎮', '📱', '📺', '🎬', '🧸', '🎨', '🛝', '🎁', '💵'];

/** What the form saves: a new reward's profiles come along with it. */
interface RewardBody {
  title: string;
  emoji?: string;
  stars: number;
}

/** A whole number in a range from text, or null. */
function wholeNumber(text: string, min: number, max: number): number | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Dialog for adding or editing a reward.
 *   <hl-reward-form-dialog [(open)]="open" [rewardId]="selectedId" />
 * A new reward can be made for several profiles at once: each gets its own copy, which is then edited on its own.
 * Editing (rewardId set) changes just that one reward, and can delete it.
 * With `askStarPin` (the big screen), adding a reward or changing its price asks for the star PIN first, when the
 * Star PIN setting is on.
 */
@Component({
  selector: 'hl-reward-form-dialog',
  imports: [AvatarComponent, Dialog, EmojiPicker, Icon, PinDialog],
  templateUrl: './reward-form-dialog.html',
  styleUrl: './reward-form-dialog.scss',
})
export class RewardFormDialog {
  readonly open = model(false);
  /** The reward to edit. Leave empty to add a new one. */
  readonly rewardId = input<number | null>(null);
  /**
   * Adding a reward, or changing what one costs, asks for the star PIN first when the Star PIN setting is on. Set on
   * the big screen, where children could make cheap rewards for themselves; the companion app leaves it off.
   */
  readonly askStarPin = input(false);

  private readonly rewards = inject(RewardService);
  private readonly profileService = inject(ProfileService);
  private readonly confirm = inject(ConfirmService);
  private readonly settings = inject(AppSettingsService);

  protected readonly profiles = this.profileService.profiles.value;
  protected readonly quickEmoji = QUICK_EMOJI;
  protected readonly maxStars = MAX_REWARD_STARS;

  protected readonly title = signal('');
  protected readonly emoji = signal('');
  /** Kept as text while typing; checked when saving. */
  protected readonly stars = signal('');
  protected readonly profileIds = signal<number[]>([]);

  /** The reward being edited, once loaded. */
  protected readonly detail = signal<Reward | null>(null);
  protected readonly isEdit = computed(() => this.rewardId() !== null);
  /** Whose reward is being edited. */
  protected readonly owner = computed(() => this.profiles().find((p) => p.id === this.detail()?.profile_id) ?? null);

  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly submitted = signal(false);
  protected readonly problem = signal<string | null>(null);

  // ── Star PIN ──────────────────────────────────────────────────
  protected readonly pinOpen = signal(false);
  protected readonly pinError = signal<string | null>(null);
  protected readonly pinChecking = signal(false);
  /** The reward waiting for the right PIN before it is saved. */
  private awaitingPin: RewardBody | null = null;

  protected readonly titleError = computed(() => this.submitted() && !this.title().trim());
  protected readonly starsError = computed(
    () => this.submitted() && wholeNumber(this.stars(), 1, MAX_REWARD_STARS) === null,
  );
  protected readonly profilesError = computed(() => this.submitted() && !this.isEdit() && !this.profileIds().length);

  constructor() {
    effect(() => {
      if (this.open()) untracked(() => this.reset());
    });
  }

  private reset() {
    this.title.set('');
    this.emoji.set('');
    this.stars.set('');
    this.profileIds.set([]);
    this.detail.set(null);
    this.submitted.set(false);
    this.saving.set(false);
    this.problem.set(null);
    this.awaitingPin = null;
    this.pinOpen.set(false);
    this.pinError.set(null);
    this.profileService.profiles.reload();
    const id = this.rewardId();
    if (id !== null) void this.load(id);
  }

  private async load(id: number) {
    this.loading.set(true);
    try {
      const reward = await this.rewards.get(id);
      this.detail.set(reward);
      this.title.set(reward.title);
      this.emoji.set(reward.emoji ?? '');
      this.stars.set(String(reward.stars));
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The reward could not be loaded.');
    } finally {
      this.loading.set(false);
    }
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }

  protected toggleProfile(id: number) {
    this.profileIds.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }

  protected readonly allPicked = computed(
    () => this.profiles().length > 0 && this.profiles().every((p) => this.profileIds().includes(p.id)),
  );

  protected toggleAll() {
    this.profileIds.set(this.allPicked() ? [] : this.profiles().map((p) => p.id));
  }

  protected async onSubmit(event: Event, titleInput: HTMLInputElement) {
    event.preventDefault();
    if (this.saving() || this.loading()) return;
    this.submitted.set(true);
    this.problem.set(null);
    if (this.titleError()) {
      titleInput.focus();
      return;
    }
    if (this.starsError() || this.profilesError()) return;

    const body: RewardBody = {
      title: this.title().trim(),
      emoji: this.emoji().trim() || undefined,
      stars: wholeNumber(this.stars(), 1, MAX_REWARD_STARS)!,
    };
    if (this.needsPin(body)) {
      this.awaitingPin = body;
      this.pinError.set(null);
      this.pinOpen.set(true);
      return;
    }
    await this.save(body);
  }

  /** A new reward, or a new price for one, where the Star PIN setting applies. A new name or emoji never asks. */
  private needsPin(body: RewardBody): boolean {
    if (!this.askStarPin() || !this.settings.starPin()) return false;
    return this.rewardId() === null || body.stars !== this.detail()?.stars;
  }

  /** The PIN pad was filled in: a right PIN saves the waiting reward, a wrong one is asked for again. */
  protected async onPin(pin: string) {
    const body = this.awaitingPin;
    if (!body || this.pinChecking()) return;
    this.pinChecking.set(true);
    this.pinError.set(null);
    try {
      if (!(await this.settings.checkStarPin(pin))) {
        this.pinError.set('Wrong PIN. Try again.');
        return;
      }
    } catch (err) {
      this.pinError.set(err instanceof Error ? err.message : 'The PIN could not be checked.');
      return;
    } finally {
      this.pinChecking.set(false);
    }
    this.awaitingPin = null;
    this.pinOpen.set(false);
    await this.save(body);
  }

  private async save(body: RewardBody) {
    this.saving.set(true);
    try {
      const id = this.rewardId();
      if (id === null) await this.rewards.create({ ...body, profile_ids: this.profileIds() });
      else await this.rewards.update(id, body);
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The reward could not be saved.');
    } finally {
      this.saving.set(false);
    }
  }

  protected async onDelete() {
    const id = this.rewardId();
    if (id === null || this.saving()) return;
    const name = this.title().trim() || 'this reward';
    const who = this.owner()?.name;
    const sure = await this.confirm.ask({
      title: 'Delete this reward?',
      message: `This deletes “${name}”${who ? ` for ${who}` : ''}. Their stars stay as they are.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!sure) return;
    this.saving.set(true);
    this.problem.set(null);
    try {
      await this.rewards.remove(id);
      this.open.set(false);
    } catch (err) {
      this.problem.set(err instanceof Error ? err.message : 'The reward could not be deleted.');
    } finally {
      this.saving.set(false);
    }
  }
}

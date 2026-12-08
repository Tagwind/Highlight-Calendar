import { Component, computed, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { Icon } from '../../icon';

export type AvatarSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
// Pixel size of each avatar size (keep in sync with the :host([data-size]) rules in avatar.scss)
const AVATAR_PX: Record<AvatarSize, number> = { xs: 24, sm: 32, md: 40, lg: 56, xl: 80 };
export type AvatarShape = 'circle' | 'square';
export type BadgeColor = 'accent' | 'success' | 'warning' | 'danger' | 'neutral';
export type BadgePosition = 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
export type BadgeValue = 'dot' | number | string | null;

/** One avatar. Used for the single-avatar inputs and for each entry of a group. */
export interface AvatarItem {
  id?: string | number;
  name?: string;
  src?: string | null;
  icon?: string | null;
  /** Overrides the initials, e.g. "+3". */
  label?: string | null;
  /** Any CSS color or var(--token). Defaults to a stable color derived from name. */
  color?: string | null;
  badge?: BadgeValue;
  badgeColor?: BadgeColor;
  badgePosition?: BadgePosition;
  /** Screen-reader text for the badge, e.g. "online" or "3 unread". */
  badgeLabel?: string | null;
  /** Full override for the accessible name. */
  ariaLabel?: string | null;
  selected?: boolean;
}

interface ResolvedAvatar {
  key: string | number;
  source: AvatarItem;
  overflow: boolean;
  src: string | null;
  showImage: boolean;
  icon: string | null;
  text: string;
  background: string;
  hasBadge: boolean;
  isDot: boolean;
  badgeText: string;
  badgeColor: BadgeColor;
  badgePosition: BadgePosition;
  accessibleName: string;
  selected: boolean;
}

@Component({
  selector: 'hl-avatar',
  imports: [NgTemplateOutlet, Icon],
  templateUrl: './avatar.html',
  styleUrl: './avatar.scss',
  host: {
    '[attr.data-size]': 'size()',
    '[attr.data-shape]': 'shape()',
  },
})
export class AvatarComponent {
  // ── Single avatar ──────────────────────────────────────────────
  readonly src = input<string | null>(null);
  readonly icon = input<string | null>(null);
  readonly name = input<string>('');
  readonly label = input<string | null>(null);
  readonly color = input<string | null>(null);
  readonly selected = input(false);
  readonly badge = input<BadgeValue>(null);
  readonly badgeLabel = input<string | null>(null);
  readonly ariaLabel = input<string | null>(null);

  // ── Group: pass an array to render several avatars ─────────────
  readonly avatars = input<AvatarItem[] | null>(null);
  /** How many to show before collapsing the rest into "+N". */
  readonly max = input(4);

  // ── Shared by both modes ───────────────────────────────────────
  readonly size = input<AvatarSize>('md');
  readonly shape = input<AvatarShape>('circle');
  readonly clickable = input(false);
  /** Defaults for every badge; a group item can override per avatar. */
  readonly badgeColor = input<BadgeColor>('accent');
  readonly badgePosition = input<BadgePosition>('bottom-right');

  /** Emits the clicked avatar (in single mode, the avatar built from the inputs). */
  readonly avatarClick = output<AvatarItem>();
  /** Emits the hidden avatars when the "+N" avatar is clicked. */
  readonly overflowClick = output<AvatarItem[]>();

  protected readonly isGroup = computed(() => this.avatars() !== null);

  private readonly single = computed<AvatarItem>(() => ({
    name: this.name(),
    src: this.src(),
    icon: this.icon(),
    label: this.label(),
    color: this.color(),
    badge: this.badge(),
    badgeLabel: this.badgeLabel(),
    ariaLabel: this.ariaLabel(),
    selected: this.selected(),
  }));

  private readonly hidden = computed(() => (this.avatars() ?? []).slice(Math.max(0, this.max())));
  
  /** Icon size inside the avatar: a bit over half the avatar. */
  protected readonly iconPx = computed(() => Math.round(AVATAR_PX[this.size()] * 0.55));

  // Remember which URLs failed so a new src retries.
  private readonly failed = signal<ReadonlySet<string>>(new Set());
  protected onImageError(src: string | null) {
    if (src) this.failed.update((s) => new Set(s).add(src));
  }

  protected readonly items = computed<ResolvedAvatar[]>(() => {
    const list = this.avatars();
    if (!list) return [this.resolve(this.single(), 'single')];

    const shown = list
      .slice(0, Math.max(0, this.max()))
      .map((a, i) => this.resolve(a, a.id ?? i));

    const extra = this.hidden().length;
    if (extra > 0) {
      shown.push(
        this.resolve(
          {
            label: `+${extra}`,
            color: 'var(--avatar-overflow-bg, #475569)',
            ariaLabel: `${extra} more`,
          },
          'overflow',
          true,
        ),
      );
    }
    return shown;
  });

  protected onClick(a: ResolvedAvatar) {
    if (a.overflow) this.overflowClick.emit(this.hidden());
    else this.avatarClick.emit(a.source);
  }

  private resolve(item: AvatarItem, key: string | number, overflow = false): ResolvedAvatar {
    const name = (item.name ?? '').trim();
    const parts = name.split(/\s+/).filter(Boolean);
    const initials = parts.length
      ? (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
      : '';

    const badge = item.badge ?? null;
    const badgeText =
      badge === null || badge === 'dot'
        ? ''
        : typeof badge === 'number'
          ? badge > 99
            ? '99+'
            : String(badge)
          : badge;

    let background = item.color ?? '';
    if (!background) {
      const seed = name.toLowerCase();
      if (!seed) background = 'var(--avatar-neutral-bg, #64748b)';
      else {
        let hue = 0;
        for (const ch of seed) hue = (hue * 31 + ch.charCodeAt(0)) % 360;
        background = `hsl(${hue} 42% 36%)`;
      }
    }

    const src = item.src ?? null;
    const base = name || item.label || 'Avatar';

    return {
      key,
      source: item,
      overflow,
      src,
      showImage: !!src && !this.failed().has(src),
      icon: item.icon ?? null,
      text: item.label || initials,
      background,
      hasBadge: badge !== null,
      isDot: badge === 'dot',
      badgeText,
      badgeColor: item.badgeColor ?? this.badgeColor(),
      badgePosition: item.badgePosition ?? this.badgePosition(),
      accessibleName: item.ariaLabel || (item.badgeLabel ? `${base}, ${item.badgeLabel}` : base),
      selected: !!item.selected,
    };
  }
}
/**
 * The full Unicode emoji set for the emoji picker, grouped into categories with search text. The data comes from the
 * emojibase-data package and is loaded on first use, so it stays out of the main bundle.
 */
export interface EmojiEntry {
  emoji: string;
  /** e.g. "grinning face". */
  label: string;
  /** Lower-case label and tags, for the search. */
  search: string;
}

export interface EmojiCategory {
  id: string;
  label: string;
  /** Shown on the category's tab. */
  icon: string;
  emoji: EmojiEntry[];
}

/** emojibase group number → category. Group 2 (skin tone and hair components) is left out. */
const CATEGORIES: Record<number, Omit<EmojiCategory, 'emoji'>> = {
  0: { id: 'smileys', label: 'Smileys & emotion', icon: '😀' },
  1: { id: 'people', label: 'People & body', icon: '👋' },
  3: { id: 'nature', label: 'Animals & nature', icon: '🐶' },
  4: { id: 'food', label: 'Food & drink', icon: '🍔' },
  5: { id: 'travel', label: 'Travel & places', icon: '✈️' },
  6: { id: 'activities', label: 'Activities', icon: '⚽' },
  7: { id: 'objects', label: 'Objects', icon: '💡' },
  8: { id: 'symbols', label: 'Symbols', icon: '❤️' },
  9: { id: 'flags', label: 'Flags', icon: '🏁' },
};
const FLAGS_GROUP = 9;

/**
 * Newer emoji than this show as empty boxes on many devices still in use (Emoji 15.0 is in Windows 11, iOS 16.4 and
 * Android 14), so they are left out.
 */
const MAX_VERSION = 15;

/**
 * Windows draws country flags as two letters ("US") instead of a flag. A flag that is drawn as one picture is about as
 * wide as any other emoji; as letters it is about twice as wide.
 */
function flagsRender(): boolean {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return true;
  ctx.font = '32px sans-serif';
  const flag = ctx.measureText('🇺🇸').width;
  const face = ctx.measureText('😀').width;
  return !face || flag < face * 1.5;
}

interface RawEmoji {
  emoji: string;
  label: string;
  tags?: string[];
  group?: number;
  order?: number;
  version: number;
}

let loaded: Promise<EmojiCategory[]> | undefined;

/** All the categories with their emoji, in Unicode's order. Loads once; later calls share the result. */
export function loadEmojiCategories(): Promise<EmojiCategory[]> {
  loaded ??= import('emojibase-data/en/data.json').then(({ default: data }) => {
    const showFlags = flagsRender();
    const byGroup = new Map<number, EmojiEntry[]>();
    const sorted = [...(data as RawEmoji[])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    for (const e of sorted) {
      if (e.group == null || !CATEGORIES[e.group] || e.version > MAX_VERSION) continue;
      if (e.group === FLAGS_GROUP && !showFlags) continue;
      const list = byGroup.get(e.group) ?? [];
      list.push({ emoji: e.emoji, label: e.label, search: `${e.label} ${(e.tags ?? []).join(' ')}`.toLowerCase() });
      byGroup.set(e.group, list);
    }
    return [...byGroup].map(([group, emoji]) => ({ ...CATEGORIES[group], emoji }));
  });
  return loaded;
}

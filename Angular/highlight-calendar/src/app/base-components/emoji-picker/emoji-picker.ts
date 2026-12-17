import { Component, input, model } from '@angular/core';

/**
 * A box to type or paste any emoji, with a row of quick picks under it for touch screens. Tapping the chosen pick
 * again clears it.
 *   <hl-emoji-picker inputId="task-emoji" [options]="['🛏️', '🪥']" [(value)]="emoji" />
 */
@Component({
  selector: 'hl-emoji-picker',
  templateUrl: './emoji-picker.html',
  styleUrl: './emoji-picker.scss',
})
export class EmojiPicker {
  readonly value = model('');
  /** The quick picks. */
  readonly options = input<readonly string[]>([]);
  /** For a <label for> outside. */
  readonly inputId = input<string | null>(null);
  readonly placeholder = input('Optional');
  readonly maxlength = input(16);

  protected pick(emoji: string) {
    this.value.set(this.value() === emoji ? '' : emoji);
  }
}

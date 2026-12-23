import { Component, DestroyRef, inject } from '@angular/core';
import { Toggle } from '../../../base-components';
import { HolidayOverlayService } from '../../../services/holiday-overlay.service';
import { OVERLAYS } from '../../../utils/holiday-overlays';

/**
 * Settings › Major events › Holiday overlays: decorations over Home and the calendar on the wall display around a
 * holiday. One switch for all of them, one for each, and a preview of each on this screen, which stops when Settings
 * is left or another of its sections opened.
 */
@Component({
  selector: 'hl-holiday-overlays-panel',
  imports: [Toggle],
  templateUrl: './holiday-overlays-panel.html',
  styleUrl: './holiday-overlays-panel.scss',
})
export class HolidayOverlaysPanel {
  protected readonly overlays = inject(HolidayOverlayService);
  protected readonly list = OVERLAYS;
  /** For the dates of the holidays that move: this year's, or next year's once they're past. */
  protected readonly today = new Date();

  constructor() {
    inject(DestroyRef).onDestroy(() => this.overlays.stopPreview());
  }
}

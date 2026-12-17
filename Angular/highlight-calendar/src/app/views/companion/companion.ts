import { Component, inject } from '@angular/core';
import { Tile } from '../../base-components';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { AppSettingsService } from '../../services/app-settings.service';
import { PendingEventsService } from '../../services/pending-events.service';

/**
 * The companion app: what a phone opens to. A title over a grid of tiles,
 * each tile going somewhere or doing something.
 */
@Component({
  imports: [PhotoEvents, Tile],
  selector: 'hl-companion',
  styleUrl: './companion.scss',
  templateUrl: './companion.html',
  // Events can be found while the app is in the background (a scan left running, later an email)
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class Companion {
  protected readonly settings = inject(AppSettingsService);
  protected readonly pending = inject(PendingEventsService);

  constructor() {
    void this.pending.load();
  }

  protected onVisibility() {
    if (document.visibilityState === 'visible') void this.pending.load();
  }

  protected reviewCaption(): string {
    const count = this.pending.count();
    if (!this.pending.loaded()) return '';
    return count ? `${count} waiting` : 'Nothing waiting';
  }
}

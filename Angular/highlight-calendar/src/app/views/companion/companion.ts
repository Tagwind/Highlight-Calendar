import { Component, inject } from '@angular/core';
import { Tile } from '../../base-components';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { AppSettingsService } from '../../services/app-settings.service';

/**
 * The companion app: what a phone opens to. A title over a grid of tiles,
 * each tile going somewhere or doing something.
 */
@Component({
  imports: [PhotoEvents, Tile],
  selector: 'hl-companion',
  styleUrl: './companion.scss',
  templateUrl: './companion.html',
})
export class Companion {
  protected readonly settings = inject(AppSettingsService);
}

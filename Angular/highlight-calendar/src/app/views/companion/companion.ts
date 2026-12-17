import { Component, inject } from '@angular/core';
import { AppSettingsService } from '../../services/app-settings.service';

/**
 * The companion app: what a phone opens to. A title over a grid of tiles,
 * each tile going somewhere or doing something.
 */
@Component({
  imports: [],
  selector: 'hl-companion',
  styleUrl: './companion.scss',
  templateUrl: './companion.html',
})
export class Companion {
  protected readonly settings = inject(AppSettingsService);
}

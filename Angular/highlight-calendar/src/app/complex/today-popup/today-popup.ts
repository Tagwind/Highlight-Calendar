import { Component, effect, inject } from '@angular/core';
import { Button, Confetti, Dialog } from '../../base-components';
import { CountdownService } from '../../services/countdown.service';
import { CountdownItem } from '../../utils/countdown';

const POPUP_MS = 30_000; // the popup closes itself, so a wall-mounted display isn't left covered

/**
 * The "Today is the day!" pop-up. It sits at the app level so it can be opened from any screen, e.g. from its
 * notification. Opened with CountdownService.showToday(). If nobody closes it, it closes itself after POPUP_MS and
 * leaves a notification behind.
 *   <hl-today-popup />
 */
@Component({
  selector: 'hl-today-popup',
  imports: [Button, Confetti, Dialog],
  templateUrl: './today-popup.html',
  styleUrl: './today-popup.scss',
})
export class TodayPopup {
  protected readonly service = inject(CountdownService);
  /** Thrown along with the confetti */
  protected readonly emojis = ['🎈', '✨', '🥳'];

  constructor() {
    effect((onCleanup) => {
      if (!this.service.todayOpen()) return;
      const timer = setTimeout(() => this.service.closedUnseen(), POPUP_MS);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected timeOf(item: CountdownItem): string {
    return item.allDay ? 'All day' : item.start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
}

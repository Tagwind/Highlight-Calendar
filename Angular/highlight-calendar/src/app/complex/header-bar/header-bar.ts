import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { filter, map } from 'rxjs';
import { Button } from '../../base-components';
import { AppSettingsService } from '../../services/app-settings.service';
import { TaskDay } from '../../services/task-day';
import { WeatherService } from '../../services/weather.service';
import { timeFormatter } from '../../utils/time-utils';
import { DateLabel } from '../date-label/date-label';

@Component({
  selector: 'hl-header-bar',
  imports: [Button, DateLabel],
  templateUrl: './header-bar.html',
  styleUrl: './header-bar.scss',
})
export class HeaderBar {
  protected settings = inject(AppSettingsService);
  protected weather = inject(WeatherService);
  protected taskDay = inject(TaskDay);
  private router = inject(Router);

  /** On the task screen the right side has back and forward buttons for its day. */
  protected onTasks = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => this.isTasksUrl(this.router.url)),
    ),
    { initialValue: this.isTasksUrl(this.router.url) },
  );

  private now = signal(new Date());
  private formatter = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));
  /** The clock text, in the zone and 12/24-hour style chosen in Settings. */
  protected time = computed(() => this.formatter().format(this.now()));

  private isTasksUrl(url: string) {
    return url.split(/[?#]/)[0] === '/tasks';
  }

  constructor() {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      this.now.set(new Date());
      // Wake up just after the minute changes, so the clock is never a minute behind
      timer = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    };
    tick();
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
  }
}

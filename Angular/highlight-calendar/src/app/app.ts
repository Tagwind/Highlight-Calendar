import { Component, computed, inject, signal, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { HeaderBar } from './complex/header-bar/header-bar';
import { NotificationCenter } from './complex/notification-center/notification-center';
import { PhotoEvents } from './complex/photo-events/photo-events';
import { ReminderDialog } from './complex/reminder-dialog/reminder-dialog';
import { TodayPopup } from './complex/today-popup/today-popup';
import { ToastHost } from './complex/toast-host/toast-host';
import { Icon } from './icon';
import { AutoSleepService } from './services/auto-sleep.service';
import { NotificationService } from './services/notification.service';
import { ThemeService } from './services/theme.service';
import { ConfirmDialog } from './base-components';

interface NavItem {
  path: string;
  label: string;
  icon: string;
}

@Component({
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    HeaderBar,
    ConfirmDialog,
    Icon,
    NotificationCenter,
    PhotoEvents,
    ReminderDialog,
    TodayPopup,
    ToastHost,
  ],
  selector: 'hl-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  /** Sidebar links, stacked from the top. */
  protected readonly topNav: NavItem[] = [
    { path: '/home', label: 'Home', icon: 'home' },
    { path: '/calendar', label: 'Calendar', icon: 'calendar' },
    { path: '/tasks', label: 'Tasks', icon: 'tasks' },
    { path: '/rewards', label: 'Rewards', icon: 'rewards' },
    { path: '/meals', label: 'Meals', icon: 'meals' },
    { path: '/smarthome', label: 'Smart Home', icon: 'smart-home' },
    { path: '/wordgame', label: 'Word Game', icon: 'word-game' },
    { path: '/lists', label: 'Lists', icon: 'lists' },
  ];
  /** Sidebar links, stacked at the bottom. */
  protected readonly bottomNav: NavItem[] = [
    { path: '/sleep', label: 'Sleep', icon: 'sleep' },
    { path: '/settings', label: 'Settings', icon: 'settings' },
  ];

  protected readonly notifications = inject(NotificationService);
  protected readonly notificationsOpen = signal(false);

  private theme = inject(ThemeService);
  private router = inject(Router);
  /** The review list for large screens (not in the companion app, which shows its own). */
  private reviewList = viewChild(PhotoEvents);

  constructor() {
    // The backend's sync sends this with problems about a calendar account (sync_engine.SETTINGS_ACTION)
    this.notifications.registerAction('open-calendar-accounts', () =>
      this.router.navigate(['/settings'], { fragment: 'calendar-accounts' }),
    );
    // The backend sends this when the AI adds events to the review list (pending_events.REVIEW_ACTION)
    this.notifications.registerAction('open-review', () => this.reviewList()?.open());
    // Falls asleep and wakes by itself during the sleep window chosen in Settings
    inject(AutoSleepService).start();
  }

  /** The deepest active route's data, updated on every navigation. */
  private routeData = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => {
        let route = this.router.routerState.snapshot.root;
        while (route.firstChild) route = route.firstChild;
        return route.data;
      }),
    ),
    { initialValue: {} as Record<string, unknown> },
  );

  /** True when the current route asks to fill the screen (route data `fullScreen`): hides the header bar. */
  protected fullScreen = computed(() => this.routeData()['fullScreen'] === true);

  /** True in the companion app (route data `companion`): hides the sidebar and the header bar. */
  protected companion = computed(() => this.routeData()['companion'] === true);

  /** True when the sidebar is hidden: in the companion app, and on screens that ask (route data `bare`, e.g. Sleep). */
  protected bare = computed(() => this.companion() || this.routeData()['bare'] === true);
}

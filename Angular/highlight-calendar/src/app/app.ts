import { Component, computed, inject, viewChild } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { HeaderBar } from './complex/header-bar/header-bar';
import { HolidayOverlay } from './complex/holiday-overlay/holiday-overlay';
import { NotificationCenter } from './complex/notification-center/notification-center';
import { PhotoEvents } from './complex/photo-events/photo-events';
import { ReminderDialog } from './complex/reminder-dialog/reminder-dialog';
import { TodayPopup } from './complex/today-popup/today-popup';
import { TimerAlarm } from './complex/timer-alarm/timer-alarm';
import { TimerPanel } from './complex/timer-panel/timer-panel';
import { ToastHost } from './complex/toast-host/toast-host';
import { Icon } from './icon';
import { AutoSleepService } from './services/auto-sleep.service';
import { HolidayOverlayService } from './services/holiday-overlay.service';
import { MealService } from './services/meal.service';
import { NotificationService } from './services/notification.service';
import { ThemeService } from './services/theme.service';
import { OPEN_UPDATES_ACTION, UpdateService } from './services/update.service';
import { SetupService } from './services/setup.service';
import { SmartHomeService } from './services/smart-home.service';
import { WordGameService } from './services/word-game.service';
import { ConfirmDialog } from './base-components';
import { isPhoneSized } from './device';

/**
 * The route data to draw the shell with before the first navigation has finished (the page's own chunk is still
 * loading). A phone opening the start page is going to the companion app (app.routes.ts), so it starts without the
 * sidebar and header bar instead of showing them for a moment and then snapping to the phone layout.
 */
function startingRouteData(): Record<string, unknown> {
  if (typeof location === 'undefined' || !isPhoneSized()) return {};
  const base = new URL(document.baseURI).pathname;
  const path = location.pathname.startsWith(base) ? location.pathname.slice(base.length) : location.pathname;
  // The start page goes to Settings instead when it carries a fragment (Google's OAuth return)
  const toCompanion = path.startsWith('companion') || (path.replace(/\/+$/, '') === '' && !location.hash);
  return toCompanion ? { companion: true } : {};
}

interface NavItem {
  path: string;
  label: string;
  icon: string;
  /** Shown only while this is true; always shown without it. */
  when?: () => boolean;
}

@Component({
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    HeaderBar,
    HolidayOverlay,
    ConfirmDialog,
    Icon,
    NotificationCenter,
    PhotoEvents,
    ReminderDialog,
    TodayPopup,
    TimerAlarm,
    TimerPanel,
    ToastHost,
  ],
  selector: 'hl-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private readonly wordGame = inject(WordGameService);
  private readonly smartHome = inject(SmartHomeService);

  private readonly allTopNav: NavItem[] = [
    { path: '/home', label: 'Home', icon: 'home' },
    { path: '/calendar', label: 'Calendar', icon: 'calendar' },
    { path: '/tasks', label: 'Tasks', icon: 'tasks' },
    { path: '/rewards', label: 'Rewards', icon: 'rewards' },
    { path: '/meals', label: 'Meals', icon: 'meals' },
    // Off until it is turned on in Settings › Smart Home
    { path: '/smarthome', label: 'Smart Home', icon: 'smart-home', when: () => this.smartHome.enabled() },
    // Off until it is turned on in Settings › Daily Word
    { path: '/wordgame', label: 'Daily Word', icon: 'word-game', when: () => this.wordGame.enabled() },
    { path: '/lists', label: 'Lists', icon: 'lists' },
  ];
  /** Sidebar links, stacked from the top. */
  protected readonly topNav = computed(() => this.allTopNav.filter((item) => !item.when || item.when()));
  /** Sidebar links, stacked at the bottom. */
  protected readonly bottomNav: NavItem[] = [
    { path: '/sleep', label: 'Sleep', icon: 'sleep' },
    { path: '/settings', label: 'Settings', icon: 'settings' },
  ];

  protected readonly notifications = inject(NotificationService);

  private theme = inject(ThemeService);
  private router = inject(Router);
  /** The review list for large screens (not in the companion app, which shows its own). */
  private reviewList = viewChild(PhotoEvents);

  constructor() {
    // The backend's sync sends this with problems about a calendar account (sync_engine.SETTINGS_ACTION)
    // (on a phone, the companion app's own Settings)
    this.notifications.registerAction('open-calendar-accounts', () =>
      this.router.navigate([this.companion() ? '/companion/settings' : '/settings'], {
        fragment: 'calendar-accounts',
      }),
    );
    // The backend sends this when the AI adds events to the review list (pending_events.REVIEW_ACTION). On a phone
    // the companion app's home has the review list, and opens it when asked to by the address
    this.notifications.registerAction('open-review', () => this.openCompanionReview() || this.reviewList()?.open());
    // ...and this when a recipe is put on the recipe review list (pending_recipes.REVIEW_ACTION): it opens that one
    // (on a phone, the companion app's review list, where recipes are listed with the events)
    const meals = inject(MealService);
    this.notifications.registerAction('open-recipe-review', async (data) => {
      if (this.openCompanionReview()) return;
      const pendingId = (data as { pending_id?: unknown } | null)?.pending_id;
      await this.router.navigate(['/meals']);
      meals.reviewRequest.set({ pendingId: typeof pendingId === 'number' ? pendingId : null });
    });
    // The server's update check sends this (blueprints/updates.py ACTION): Settings › System › Updates
    this.notifications.registerAction(OPEN_UPDATES_ACTION, () =>
      this.router.navigate([this.companion() ? '/companion/settings' : '/settings'], { fragment: 'updates' }),
    );
    // Reloads every screen when the server runs a new build (an installed update)
    inject(UpdateService);
    // Goes to the sleep screen by itself once left untouched as long as Settings says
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
    { initialValue: startingRouteData() },
  );

  /** True when the current route asks to fill the screen (route data `fullScreen`): hides the header bar. */
  protected fullScreen = computed(() => this.routeData()['fullScreen'] === true);

  /** True in the companion app (route data `companion`): hides the sidebar and the header bar. */
  protected companion = computed(() => this.routeData()['companion'] === true);

  /** A page inside the companion app (route data `companionTitle`): its name, on a bar with a way back to the tiles. */
  protected companionTitle = computed(() => {
    const title = this.routeData()['companionTitle'];
    return this.companion() && typeof title === 'string' ? title : null;
  });

  /** In the companion app, goes to its home with the review list open, and says so; elsewhere does nothing. */
  private openCompanionReview(): boolean {
    if (!this.companion()) return false;
    void this.router.navigate(['/companion'], { queryParams: { review: 1 } });
    return true;
  }

  private readonly holidayOverlays = inject(HolidayOverlayService);
  private readonly setup = inject(SetupService);

  /**
   * The holiday overlay to show: one Settings is previewing, on any screen; otherwise the one in season, if it is
   * switched on, over Home and the calendar (route data `holidayOverlay`) on the wall display only. Never on a
   * screen that asks for less motion.
   */
  protected readonly holidayOverlay = computed(() => {
    if (this.holidayOverlays.reducedMotion()) return null;
    const preview = this.holidayOverlays.preview();
    if (preview) return preview;
    if (!this.setup.status()?.wall_display || this.routeData()['holidayOverlay'] !== true) return null;
    return this.holidayOverlays.inSeason();
  });

  /** True when the sidebar is hidden: in the companion app, and on screens that ask (route data `bare`, e.g. Sleep). */
  protected bare = computed(() => this.companion() || this.routeData()['bare'] === true);
}

import { Component, computed, effect, inject, resource, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { Theme, ThemeService } from '../../services/theme.service';
import { CalendarAccountsPanel } from './calendar-accounts-panel/calendar-accounts-panel';
import { MajorEventsPanel } from './major-events-panel/major-events-panel';
import { Profiles } from './profiles/profiles';
import {
  AvatarComponent,
  Button,
  DatePicker,
  DatePickerValue,
  DropDown,
  DropDownOption,
  PinDialog,
  TextInput,
  Toggle,
} from '../../base-components';
import { deviceTimeZone, TIME_ZONE_SEARCH_NAMES, timeZoneList } from '../../utils/time-utils';
import { locationKey, locationLabel, WeatherLocation } from '../../models/weather';
import { WeatherService } from '../../services/weather.service';
import { TASK_SEASONS } from '../../complex';
import { Season } from '../../models';
import {
  AppSettingsService,
  CALENDAR_NAME_MAX,
  COMPLETED_TASKS_MODES,
  DEFAULT_UP_FOR_GRABS_NAME,
  UP_FOR_GRABS_NAME_MAX,
  DEFAULT_HONEY_DO_NAME,
  HONEY_DO_NAME_MAX,
  COUNTDOWN_CYCLE_SECONDS,
  DEFAULT_CALENDAR_NAME,
  ProfileService,
  RewardService,
  SlideshowService,
  ConfirmService,
  SmartHomeService,
  ToastService,
  WordGameService,
} from '../../services';
import {
  DEFAULT_HOME_ASSISTANT_URL,
  SLIDESHOW_SECONDS,
  SlideshowSeconds,
  WORD_GAME_DIFFICULTIES,
  WORD_GAME_MAX_STARS,
} from '../../models';

/** How long typing in the reward email box pauses before it is saved. */
const EMAIL_SAVE_DELAY_MS = 800;

type SectionId =
  'general' | 'profiles' | 'calendar' | 'events' | 'wordgame' | 'smarthome' | 'notifications' | 'privacy';

const pad = (n: number) => String(n).padStart(2, '0');
/** Days in each month of a year that isn't a leap year (a season can't start on Feb 29). */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const MONTH_OPTIONS: DropDownOption[] = MONTH_DAYS.map((_, i) => ({
  value: pad(i + 1),
  label: new Date(2001, i, 1).toLocaleDateString(undefined, { month: 'long' }),
}));
const DAY_OPTIONS: DropDownOption[][] = MONTH_DAYS.map((days) =>
  Array.from({ length: days }, (_, i) => ({ value: pad(i + 1), label: String(i + 1) })),
);

const MIN_CITY_LETTERS = 2; // Open-Meteo returns nothing for shorter searches
const CITY_SEARCH_DELAY_MS = 300;

function toCityOption(city: WeatherLocation): DropDownOption {
  return { value: locationKey(city), label: locationLabel(city) };
}

@Component({
  selector: 'hl-settings',
  imports: [
    AvatarComponent,
    Button,
    CalendarAccountsPanel,
    DatePicker,
    DropDown,
    MajorEventsPanel,
    PinDialog,
    Profiles,
    TextInput,
    Toggle,
  ],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class Settings {
  protected themeService = inject(ThemeService);
  protected appSettings = inject(AppSettingsService);
  protected readonly nameMax = CALENDAR_NAME_MAX;
  protected readonly nameDefault = DEFAULT_CALENDAR_NAME;
  private weather = inject(WeatherService);

  // First option means "no zone chosen": follow whatever zone the device is set to
  protected readonly zoneOptions: DropDownOption[] = [
    { value: '', label: `This device (${deviceTimeZone()})` },
    ...timeZoneList().map((zone) => ({
      value: zone,
      label: zone.replaceAll('_', ' '),
      keywords: TIME_ZONE_SEARCH_NAMES[zone],
    })),
  ];
  private zoneValues = new Set(this.zoneOptions.map((o) => o.value));
  // A saved zone this browser doesn't list shows as the device option, matching what the clock does
  protected zoneValue = computed(() => {
    const saved = this.appSettings.timeZone();
    return this.zoneValues.has(saved) ? saved : '';
  });
  protected readonly timeFormatOptions: DropDownOption[] = [
    { value: '12', label: '12-hour (3:30 PM)' },
    { value: '24', label: '24-hour (15:30)' },
  ];

  protected readonly countdownCycleOptions: DropDownOption[] = [
    { value: '0', label: 'Next up only (no cycling)' },
    { value: '5', label: 'Every 5 seconds' },
    { value: '10', label: 'Every 10 seconds' },
    { value: '30', label: 'Every 30 seconds' },
    { value: '60', label: 'Every minute' },
  ];

  protected readonly grabsNameDefault = DEFAULT_UP_FOR_GRABS_NAME;
  protected readonly grabsNameMax = UP_FOR_GRABS_NAME_MAX;
  protected readonly honeyNameDefault = DEFAULT_HONEY_DO_NAME;
  protected readonly honeyNameMax = HONEY_DO_NAME_MAX;
  protected readonly seasons = TASK_SEASONS;
  protected readonly monthOptions = MONTH_OPTIONS;

  /** The day picker's choices for the month a season starts in. */
  protected dayOptions(season: Season): DropDownOption[] {
    return DAY_OPTIONS[Number(this.appSettings.seasonStarts()[season].slice(0, 2)) - 1];
  }

  /** A new month for a season's start keeps its day, or the month's last day if it has fewer. */
  protected onSeasonMonth(season: Season, value: string | string[] | null) {
    if (typeof value !== 'string') return;
    const day = Math.min(Number(this.appSettings.seasonStarts()[season].slice(3)), MONTH_DAYS[Number(value) - 1]);
    this.appSettings.setSeasonStart(season, `${value}-${pad(day)}`);
  }

  protected onSeasonDay(season: Season, value: string | string[] | null) {
    if (typeof value !== 'string') return;
    this.appSettings.setSeasonStart(season, `${this.appSettings.seasonStarts()[season].slice(0, 2)}-${value}`);
  }

  protected readonly completedTasksOptions: DropDownOption[] = [
    { value: 'hide', label: 'Hide completed tasks' },
    { value: 'keep', label: 'Keep completed tasks' },
    { value: 'list', label: 'Move to completed task list' },
  ];

  private route = inject(ActivatedRoute);

  // ── Star PIN ──────────────────────────────────────────────────
  /**
   * The companion app is the grown-ups': there the PIN can be turned off or changed without the old one (which is
   * also how a forgotten PIN is replaced). On the calendar screen the current PIN is asked for first.
   */
  private readonly inCompanion = this.route.snapshot.data?.['companion'] === true;
  /** What the switch shows: follows the setting, but shows the new position while the PIN dialog is open. */
  protected readonly starPinToggle = signal(false);
  private readonly followStarPin = effect(() => this.starPinToggle.set(this.appSettings.starPin()));
  protected readonly pinOpen = signal(false);
  protected readonly pinError = signal<string | null>(null);
  protected readonly pinBusy = signal(false);
  /** The step the PIN dialog is on: the current PIN, a new one, or the new one again. Null when it is closed. */
  private readonly pinStep = signal<'current' | 'new' | 'confirm' | null>(null);
  /** What happens once the current PIN is right. */
  private afterCurrentPin: 'off' | 'change' = 'change';
  private newPin = '';
  /** Said under the button once a PIN has been made. */
  protected readonly starPinNote = signal<string | null>(null);

  protected readonly pinTitle = computed(() => {
    switch (this.pinStep()) {
      case 'current':
        return 'Enter PIN';
      case 'confirm':
        return 'Confirm PIN';
      default:
        return this.appSettings.starPinSet() ? 'Change PIN' : 'Create PIN';
    }
  });
  protected readonly pinMessage = computed(() => {
    switch (this.pinStep()) {
      case 'current':
        return 'Enter the current PIN to change this setting.';
      case 'confirm':
        return 'Enter the new PIN again.';
      default:
        return 'Choose a 4-digit PIN. It is asked for when a task with stars is added on the calendar screen.';
    }
  });

  protected onStarPinToggle(on: boolean) {
    this.starPinNote.set(null);
    if (on) {
      // There must be a PIN to ask for: making one turns the setting on
      if (this.appSettings.starPinSet()) this.appSettings.setStarPin(true);
      else this.openPin('new');
    } else if (this.inCompanion || !this.appSettings.starPinSet()) {
      this.appSettings.setStarPin(false);
    } else {
      this.afterCurrentPin = 'off';
      this.openPin('current');
    }
  }

  protected onCreatePin() {
    this.starPinNote.set(null);
    if (this.appSettings.starPinSet() && !this.inCompanion) {
      this.afterCurrentPin = 'change';
      this.openPin('current');
    } else {
      this.openPin('new');
    }
  }

  private openPin(step: 'current' | 'new') {
    this.pinError.set(null);
    this.pinStep.set(step);
    this.pinOpen.set(true);
  }

  protected async onPinEntered(pin: string) {
    const step = this.pinStep();
    this.pinError.set(null);
    if (step === 'current') {
      if (await this.pinTask(() => this.appSettings.checkStarPin(pin), 'The PIN could not be checked.')) {
        if (this.afterCurrentPin === 'off') {
          this.appSettings.setStarPin(false);
          this.finishPin();
        } else {
          this.pinStep.set('new');
        }
      } else if (this.pinError() === null) {
        this.pinError.set('Wrong PIN. Try again.');
      }
    } else if (step === 'new') {
      this.newPin = pin;
      this.pinStep.set('confirm');
    } else if (step === 'confirm') {
      if (pin !== this.newPin) {
        this.pinError.set("The PINs didn't match. Choose a PIN again.");
        this.pinStep.set('new');
        return;
      }
      const saved = await this.pinTask(async () => {
        await this.appSettings.createStarPin(pin);
        return true;
      }, 'The PIN could not be saved.');
      if (saved) {
        this.finishPin();
        this.starPinNote.set('PIN saved.');
      }
    }
  }

  /** Runs a call to the server with the pad waiting; a failure is shown in the dialog. */
  private async pinTask(run: () => Promise<boolean>, failed: string): Promise<boolean> {
    this.pinBusy.set(true);
    try {
      return await run();
    } catch (err) {
      this.pinError.set(err instanceof Error ? err.message : failed);
      return false;
    } finally {
      this.pinBusy.set(false);
    }
  }

  private finishPin() {
    this.pinStep.set(null);
    this.newPin = '';
    this.pinOpen.set(false);
  }

  /** Closed before the end (Cancel, Escape or a click outside): nothing changes, and the switch goes back. */
  protected onPinClosed() {
    if (this.pinStep() === null) return;
    this.pinStep.set(null);
    this.newPin = '';
    this.starPinToggle.set(this.appSettings.starPin());
  }

  protected sections: { id: SectionId; label: string; icon: string }[] = [
    { id: 'general', label: 'General', icon: '⚙️' },
    { id: 'profiles', label: 'Profiles', icon: '👤' },
    { id: 'calendar', label: 'Calendars', icon: '📅' },
    { id: 'events', label: 'Major events', icon: '🎉' },
    { id: 'wordgame', label: 'Daily Word', icon: '🔤' },
    { id: 'smarthome', label: 'Smart Home', icon: '🏠' },
  ];

  protected themes: { value: Theme; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'indigo', label: 'Indigo' },
  ];

  // Landing from the Google OAuth redirect opens the Calendars section
  protected section = signal<SectionId>(this.initialSection());
  // ... and so does a link to #calendar-accounts while Settings is already open (from the notification center)
  private readonly followFragment = this.route.fragment.pipe(takeUntilDestroyed()).subscribe((f) => {
    if (f === 'calendar-accounts') this.section.set('calendar');
    if (f?.startsWith('smart-home')) this.section.set('smarthome');
  });

  protected onZone(value: string | string[] | null) {
    if (typeof value === 'string') this.appSettings.setTimeZone(value);
  }

  // City search: [(query)] is what's typed in the drop-down; the lookup waits for a pause in typing
  protected cityQuery = signal('');
  private debouncedQuery = signal('');
  private lastResults = signal<WeatherLocation[]>([]);
  private cityResults = resource({
    params: () => (this.debouncedQuery().length >= MIN_CITY_LETTERS ? this.debouncedQuery() : undefined),
    loader: ({ params, abortSignal }) => this.weather.searchCities(params, abortSignal),
  });

  protected readonly unitOptions: DropDownOption[] = [
    { value: 'imperial', label: 'Imperial (°F)' },
    { value: 'metric', label: 'Metric (°C)' },
  ];

  protected cityValue = computed(() => {
    const saved = this.appSettings.weatherLocation();
    return saved ? locationKey(saved) : null;
  });

  protected cityOptions = computed<DropDownOption[]>(() => {
    const typed = this.cityQuery().trim();
    if (typed.length >= MIN_CITY_LETTERS) return this.lastResults().map(toCityOption);
    // Nothing typed yet: the list holds the current city so it shows as selected
    const saved = this.appSettings.weatherLocation();
    return saved && !typed ? [toCityOption(saved)] : [];
  });

  protected cityLoading = computed(() => {
    const typed = this.cityQuery().trim();
    return typed.length >= MIN_CITY_LETTERS && (typed !== this.debouncedQuery() || this.cityResults.isLoading());
  });

  protected cityEmptyText = computed(() => {
    if (this.cityQuery().trim().length < MIN_CITY_LETTERS) return 'Type at least 2 letters';
    return this.cityResults.error() ? 'Couldn’t reach the city search' : 'No cities found';
  });

  constructor() {
    void this.loadRewardSettings();
    void this.loadSlideshowSettings();
    effect((onCleanup) => {
      const typed = this.cityQuery().trim();
      const timer = setTimeout(() => this.debouncedQuery.set(typed), typed ? CITY_SEARCH_DELAY_MS : 0);
      onCleanup(() => clearTimeout(timer));
    });
    // Keep the previous results on screen while the next lookup runs
    effect(() => {
      if (this.debouncedQuery().length < MIN_CITY_LETTERS) this.lastResults.set([]);
      else if (this.cityResults.hasValue()) this.lastResults.set(this.cityResults.value());
    });
  }

  protected onCity(value: string | string[] | null) {
    if (typeof value !== 'string') return;
    const city = this.lastResults().find((c) => locationKey(c) === value);
    if (city) this.appSettings.setWeatherLocation(city);
  }

  protected onUnits(value: string | string[] | null) {
    if (value === 'imperial' || value === 'metric') this.appSettings.setWeatherUnits(value);
  }

  protected onCountdownCycle(value: string | string[] | null) {
    const seconds = typeof value === 'string' ? Number(value) : NaN;
    const match = COUNTDOWN_CYCLE_SECONDS.find((n) => n === seconds);
    if (match !== undefined) this.appSettings.setCountdownCycleSeconds(match);
  }

  /** The pop-up time as the time picker wants it: a Date on any day, at that time. */
  protected readonly popupTimePicked = computed(() => {
    const [hours, minutes] = this.appSettings.countdownPopupTime().split(':').map(Number);
    return new Date(2000, 0, 1, hours, minutes);
  });

  protected onPopupTime(value: DatePickerValue) {
    if (!(value instanceof Date)) return; // cleared: keep the time it had
    const pad = (n: number) => String(n).padStart(2, '0');
    this.appSettings.setCountdownPopupTime(`${pad(value.getHours())}:${pad(value.getMinutes())}`);
  }

  /** A sleep window time (HH:MM, or '' for none) as the time picker wants it: a Date at that time, or null. */
  private pickedTime(time: string): Date | null {
    if (!time) return null;
    const [hours, minutes] = time.split(':').map(Number);
    return new Date(2000, 0, 1, hours, minutes);
  }
  protected readonly sleepStartPicked = computed(() => this.pickedTime(this.appSettings.sleepStart()));
  protected readonly sleepEndPicked = computed(() => this.pickedTime(this.appSettings.sleepEnd()));

  /** A picked time as HH:MM; cleared ('') means the calendar never sleeps by itself. */
  private timeOf(value: DatePickerValue): string | null {
    if (value === null) return '';
    if (!(value instanceof Date)) return null;
    return `${pad(value.getHours())}:${pad(value.getMinutes())}`;
  }

  protected onSleepStart(value: DatePickerValue) {
    const time = this.timeOf(value);
    if (time !== null) this.appSettings.setSleepStart(time);
  }

  protected onSleepEnd(value: DatePickerValue) {
    const time = this.timeOf(value);
    if (time !== null) this.appSettings.setSleepEnd(time);
  }

  protected onCompletedTasks(value: string | string[] | null) {
    const match = COMPLETED_TASKS_MODES.find((mode) => mode === value);
    if (match) this.appSettings.setCompletedTasks(match);
  }

  // ── Reward emails ─────────────────────────────────────────────
  private readonly rewards = inject(RewardService);
  /** Who is emailed when a reward is redeemed, as typed. */
  protected readonly rewardEmail = signal('');
  /** The server can send email; null until it has said. */
  protected readonly rewardEmailReady = signal<boolean | null>(null);
  protected readonly rewardEmailError = signal<string | null>(null);
  protected readonly testEmailSending = signal(false);
  protected readonly testEmailStatus = signal<string | null>(null);
  private rewardEmailTimer: ReturnType<typeof setTimeout> | undefined;
  private rewardEmailEdited = false;

  private async loadRewardSettings() {
    try {
      const saved = await this.rewards.getSettings();
      if (!this.rewardEmailEdited) this.rewardEmail.set(saved.email);
      this.rewardEmailReady.set(saved.email_ready);
    } catch {
      // Backend unreachable: the box starts empty
    }
  }

  protected onRewardEmail(value: string) {
    this.rewardEmailEdited = true;
    this.rewardEmail.set(value);
    this.testEmailStatus.set(null);
    clearTimeout(this.rewardEmailTimer);
    this.rewardEmailTimer = setTimeout(() => void this.saveRewardEmail(), EMAIL_SAVE_DELAY_MS);
  }

  private async saveRewardEmail(): Promise<boolean> {
    clearTimeout(this.rewardEmailTimer);
    try {
      const saved = await this.rewards.saveEmail(this.rewardEmail());
      this.rewardEmailReady.set(saved.email_ready);
      this.rewardEmailError.set(null);
      return true;
    } catch (err) {
      this.rewardEmailError.set(err instanceof Error ? err.message : 'Could not save');
      return false;
    }
  }

  protected async sendTestEmail() {
    this.testEmailSending.set(true);
    this.testEmailStatus.set(null);
    try {
      // Whatever is in the box is what gets the test, even if typing hasn't paused yet
      if (!(await this.saveRewardEmail())) return;
      await this.rewards.sendTestEmail();
      this.testEmailStatus.set('Test email sent. Check the inbox (and the spam folder).');
    } catch (err) {
      this.rewardEmailError.set(err instanceof Error ? err.message : 'The test email could not be sent');
    } finally {
      this.testEmailSending.set(false);
    }
  }

  // ── Sleep slideshow ───────────────────────────────────────────
  private readonly slideshow = inject(SlideshowService);
  /** The photo folder, as typed. */
  protected readonly slideshowFolder = signal('');
  protected readonly slideshowSeconds = signal<SlideshowSeconds>(10);
  protected readonly slideshowError = signal<string | null>(null);
  /** What a look through the folder found, e.g. "Found 1,234 photos". */
  protected readonly slideshowStatus = signal<string | null>(null);
  protected readonly slideshowChecking = signal(false);
  protected readonly slideshowNoRepeats = signal(true);
  protected readonly slideshowSecondsOptions: DropDownOption[] = SLIDESHOW_SECONDS.map((s) => ({
    value: String(s),
    label: s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : `${s / 60} minutes`,
  }));
  private slideshowTimer: ReturnType<typeof setTimeout> | undefined;
  private slideshowEdited = false;
  /** Counts folder checks, so an older one finishing late doesn't overwrite a newer one's result. */
  private slideshowCheck = 0;

  private async loadSlideshowSettings() {
    try {
      const saved = await this.slideshow.getSettings();
      const seconds = SLIDESHOW_SECONDS.find((s) => s === saved.seconds);
      if (seconds !== undefined) this.slideshowSeconds.set(seconds);
      if (typeof saved.no_repeats === 'boolean') this.slideshowNoRepeats.set(saved.no_repeats);
      if (!this.slideshowEdited && typeof saved.folder === 'string') {
        this.slideshowFolder.set(saved.folder);
        if (saved.folder) void this.checkSlideshowFolder(false);
      }
    } catch {
      // Backend unreachable: the box starts empty
    }
  }

  protected onSlideshowFolder(value: string) {
    this.slideshowEdited = true;
    this.slideshowFolder.set(value);
    this.slideshowStatus.set(null);
    clearTimeout(this.slideshowTimer);
    this.slideshowTimer = setTimeout(() => void this.saveSlideshowFolder(), EMAIL_SAVE_DELAY_MS);
  }

  private async saveSlideshowFolder() {
    try {
      const saved = await this.slideshow.saveSettings({ folder: this.slideshowFolder() });
      this.slideshowError.set(null);
      if (saved.folder) await this.checkSlideshowFolder(true);
    } catch (err) {
      this.slideshowError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  /** Asks the server to look through the folder, and shows how many photos it found. */
  protected async checkSlideshowFolder(refresh: boolean) {
    const check = ++this.slideshowCheck;
    this.slideshowChecking.set(true);
    try {
      const { folder, count } = await this.slideshow.countPhotos(refresh);
      if (check !== this.slideshowCheck) return;
      this.slideshowError.set(null);
      this.slideshowStatus.set(
        !folder
          ? null
          : count
            ? `Found ${count.toLocaleString()} photo${count === 1 ? '' : 's'}`
            : 'No photos found in this folder or the folders inside it',
      );
    } catch (err) {
      if (check !== this.slideshowCheck) return;
      this.slideshowStatus.set(null);
      this.slideshowError.set(err instanceof Error ? err.message : "Couldn't check the folder");
    } finally {
      if (check === this.slideshowCheck) this.slideshowChecking.set(false);
    }
  }

  protected async onSlideshowNoRepeats(on: boolean) {
    this.slideshowNoRepeats.set(on);
    try {
      await this.slideshow.saveSettings({ no_repeats: on });
    } catch (err) {
      this.slideshowError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  protected async onSlideshowSeconds(value: string | string[] | null) {
    const seconds = SLIDESHOW_SECONDS.find((s) => String(s) === value);
    if (seconds === undefined) return;
    this.slideshowSeconds.set(seconds);
    try {
      await this.slideshow.saveSettings({ seconds });
    } catch (err) {
      this.slideshowError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  protected onTimeFormat(value: string | string[] | null) {
    if (value === '12' || value === '24') this.appSettings.setTimeFormat(value);
  }

  // ── Daily Word ───────────────────────────────────────────────
  protected readonly wordGame = inject(WordGameService);
  private readonly profileService = inject(ProfileService);
  protected readonly wordGameError = signal<string | null>(null);
  protected readonly difficultyOptions: DropDownOption[] = WORD_GAME_DIFFICULTIES.map((d) => ({ ...d }));
  /** 0 ("None") up to the most the server allows. */
  protected readonly starOptions: DropDownOption[] = Array.from({ length: WORD_GAME_MAX_STARS + 1 }, (_, n) => ({
    value: String(n),
    label: n ? `${n} ⭐` : 'None',
  }));
  /** Every profile, with whether it plays (off until turned on) and its difficulty (hard unless changed). */
  protected readonly wordGamePlayers = computed(() => {
    const flags = new Map(this.wordGame.settings.value().profiles.map((p) => [p.profile_id, p]));
    return this.profileService.profiles.value().map((profile) => ({
      profile,
      enabled: flags.get(profile.id)?.enabled ?? false,
      difficulty: flags.get(profile.id)?.difficulty ?? 'hard',
    }));
  });

  protected onWordGame(enabled: boolean) {
    void this.saveWordGame({ enabled });
  }

  protected onWordGamePlayer(profileId: number, enabled: boolean) {
    void this.saveWordGame({ profiles: [{ profile_id: profileId, enabled }] });
  }

  protected onWordGameDifficulty(profileId: number, value: string | string[] | null) {
    const difficulty = WORD_GAME_DIFFICULTIES.find((d) => d.value === value)?.value;
    if (difficulty) void this.saveWordGame({ profiles: [{ profile_id: profileId, difficulty }] });
  }

  protected onWordGameStars(which: 'stars_quick' | 'stars_pass', value: string | string[] | null) {
    const n = Number(value);
    if (typeof value === 'string' && Number.isInteger(n)) void this.saveWordGame({ [which]: n });
  }

  private async saveWordGame(change: Parameters<WordGameService['updateSettings']>[0]) {
    this.wordGameError.set(null);
    try {
      await this.wordGame.updateSettings(change);
    } catch (err) {
      this.wordGameError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  // ── Smart Home ───────────────────────────────────────────────
  protected readonly smartHome = inject(SmartHomeService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  protected readonly smartHomeError = signal<string | null>(this.signInError(this.route.snapshot.fragment));
  /** What's typed in the address box: the saved address, or where a new Home Assistant answers, until edited. */
  protected readonly smartHomeUrlTyped = signal<string | null>(null);
  protected readonly smartHomeUrl = computed(
    () => this.smartHomeUrlTyped() ?? (this.smartHome.settings.value().url || DEFAULT_HOME_ASSISTANT_URL),
  );
  protected readonly disconnecting = signal(false);
  protected readonly defaultHomeAssistantUrl = DEFAULT_HOME_ASSISTANT_URL;

  protected onSmartHomeSignIn() {
    const url = this.smartHomeUrl().trim();
    if (!url) {
      this.smartHomeError.set("Enter Home Assistant's address first");
      return;
    }
    this.smartHome.signIn(url);
  }

  protected async onSmartHomeDisconnect() {
    const { home } = this.smartHome.settings.value();
    const confirmed = await this.confirm.ask({
      title: 'Disconnect Home Assistant?',
      message: `The calendar will stop controlling ${home || 'your home'} until you sign in again.`,
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!confirmed) return;
    this.smartHomeError.set(null);
    this.disconnecting.set(true);
    try {
      const tokenDeleted = await this.smartHome.disconnect();
      if (!tokenDeleted) {
        this.toast.show({
          title: 'Disconnected',
          description:
            'Home Assistant couldn\'t be reached, so its token is still there. Delete "Highlight Calendar" under ' +
            'your profile › Security in Home Assistant.',
          kind: 'info',
        });
      }
    } catch (err) {
      this.smartHomeError.set(err instanceof Error ? err.message : 'Could not disconnect');
    } finally {
      this.disconnecting.set(false);
    }
  }

  /** The reason a "Sign in with Home Assistant" came back without connecting (#smart-home=error&message=…). */
  private signInError(fragment: string | null): string | null {
    const params = new URLSearchParams(fragment ?? '');
    return params.get('smart-home') === 'error' ? params.get('message') || "Signing in didn't work" : null;
  }

  protected async onSmartHome(enabled: boolean) {
    this.smartHomeError.set(null);
    try {
      await this.smartHome.updateSettings({ enabled });
    } catch (err) {
      this.smartHomeError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  private initialSection(): SectionId {
    const f = this.route.snapshot.fragment ?? '';
    if (f.startsWith('smart-home')) return 'smarthome';
    return f === 'calendar-accounts' || f.startsWith('connect-wizard=') ? 'calendar' : 'general';
  }
}

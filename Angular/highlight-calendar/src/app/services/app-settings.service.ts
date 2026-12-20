import { computed, inject, Injectable, signal, WritableSignal } from '@angular/core';
import { Season } from '../models/task';
import { WeatherLocation, WeatherUnits } from '../models/weather';
import { canonicalTimeZone, deviceTimeZone, TimeFormat } from '../utils/time-utils';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

export const DEFAULT_CALENDAR_NAME = 'High Light';
export const CALENDAR_NAME_MAX = 40;
const SAVE_DELAY_MS = 500;

interface TimeSettings {
  time_zone: string;
  time_format: TimeFormat;
}

/** Seconds each countdown stays in the header; 0 shows only the next event up and never cycles. */
export type CountdownCycleSeconds = 0 | 5 | 10 | 30 | 60;
export const COUNTDOWN_CYCLE_SECONDS: readonly CountdownCycleSeconds[] = [0, 5, 10, 30, 60];

/** The earliest time of day the "Today is the day!" pop-up appears, as HH:MM. */
export const DEFAULT_POPUP_TIME = '06:30';
const POPUP_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

interface CountdownSettings {
  cycle_seconds: CountdownCycleSeconds;
  popup_time: string;
}

/** What happens to a task on the task screen once it is completed. */
export type CompletedTasksMode = 'hide' | 'keep' | 'list';
export const DEFAULT_UP_FOR_GRABS_NAME = 'Up for grabs';
export const UP_FOR_GRABS_NAME_MAX = 40;

export const DEFAULT_HONEY_DO_NAME = 'Honey do';
export const HONEY_DO_NAME_MAX = 40;

/** The day each season starts, as MM-DD. A season lasts until the next one starts. */
export type SeasonStarts = Record<Season, string>;
export const SEASONS: readonly Season[] = ['spring', 'summer', 'fall', 'winter'];
export const DEFAULT_SEASON_STARTS: SeasonStarts = { spring: '03-01', summer: '06-01', fall: '09-01', winter: '12-01' };

export const COMPLETED_TASKS_MODES: readonly CompletedTasksMode[] = ['hide', 'keep', 'list'];

interface TaskSettings {
  completed_tasks: CompletedTasksMode;
  board_order: number[];
  hidden_profiles: number[];
  up_for_grabs: boolean;
  up_for_grabs_name: string;
  honey_do: boolean;
  honey_do_name: string;
  seasons: SeasonStarts;
  /** Creating a task with stars on the big screen asks for the star PIN. */
  star_pin: boolean;
  /** A star PIN has been made. */
  star_pin_set: boolean;
}

/** The star PIN is four digits. */
export const STAR_PIN_LENGTH = 4;

/** Auto sleep: minutes untouched before the calendar goes to the sleep screen by itself; 0 means never. */
export const SLEEP_AFTER_MINUTES: readonly number[] = [0, 5, 10, 15, 30, 60, 120, 180, 240];

interface SleepSettings {
  sleep_after_minutes: number;
}

interface WeatherSettings {
  enabled: boolean;
  units: WeatherUnits;
  location: WeatherLocation | null;
}

/** App-wide settings kept in the backend's app_settings table. */
@Injectable({ providedIn: 'root' })
export class AppSettingsService {
  private readonly api = inject(ApiClient);

  /** What the user typed; '' when never set. Updates on every keystroke so the header follows along. */
  readonly calendarName = signal('');
  /** The name to display: the saved one, or the default when empty. */
  readonly calendarTitle = computed(() => this.calendarName().trim() || DEFAULT_CALENDAR_NAME);
  readonly saveError = signal<string | null>(null);

  /** The chosen IANA time zone; '' means "use this device's zone". */
  readonly timeZone = signal('');
  readonly timeFormat = signal<TimeFormat>('12');
  /** The zone clocks should use: the chosen one if this browser knows it, otherwise the device's. */
  readonly effectiveTimeZone = computed(() => canonicalTimeZone(this.timeZone()) ?? deviceTimeZone());
  readonly timeSaveError = signal<string | null>(null);

  readonly weatherEnabled = signal(false);
  readonly weatherUnits = signal<WeatherUnits>('imperial');
  readonly weatherLocation = signal<WeatherLocation | null>(null);
  readonly weatherSaveError = signal<string | null>(null);

  readonly countdownCycleSeconds = signal<CountdownCycleSeconds>(10);
  /** The earliest time of day (HH:MM) the "Today is the day!" pop-up appears, so it doesn't go off overnight. */
  readonly countdownPopupTime = signal(DEFAULT_POPUP_TIME);
  /** The countdown settings have come back from the server (or it couldn't be reached). */
  readonly countdownSettingsLoaded = signal(false);
  readonly countdownSaveError = signal<string | null>(null);

  /** hide: a completed task goes. keep: it stays in the list, shown as done. list: it moves to a completed list. */
  readonly completedTasks = signal<CompletedTasksMode>('hide');
  /** The order of the profiles' lists on the task screen, as profile ids. */
  readonly taskBoardOrder = signal<number[]>([]);
  /** Profiles turned off in the task screen's Filter, so they have no list. */
  readonly taskHiddenProfiles = signal<number[]>([]);
  /** Show the shared up for grabs list on the task screen. */
  readonly upForGrabs = signal(false);
  /** What that list is called. */
  readonly upForGrabsName = signal(DEFAULT_UP_FOR_GRABS_NAME);
  /** Show the honey do list on the task screen. */
  readonly honeyDo = signal(false);
  /** What that list is called. */
  readonly honeyDoName = signal(DEFAULT_HONEY_DO_NAME);
  /** When each of the honey do list's seasons starts. */
  readonly seasonStarts = signal<SeasonStarts>(DEFAULT_SEASON_STARTS);
  /** The task settings have come back from the server (or it couldn't be reached), so what they decide can be drawn. */
  readonly taskSettingsLoaded = signal(false);
  /** Creating a task with stars on the big screen asks for the star PIN first. */
  readonly starPin = signal(false);
  /** A star PIN has been made, so asking for it can be turned on. */
  readonly starPinSet = signal(false);
  readonly taskSaveError = signal<string | null>(null);

  /** Minutes untouched before the calendar goes to the sleep screen by itself; 0 means never. */
  readonly sleepAfterMinutes = signal(0);
  readonly sleepSaveError = signal<string | null>(null);

  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private edited = new Set<string>();
  /** Saves sent and not answered yet. */
  private savesInFlight = 0;
  private pendingTime: Partial<TimeSettings> = {};
  private pendingWeather: Partial<WeatherSettings> = {};
  private pendingCountdown: Partial<CountdownSettings> = {};
  private pendingTasks: Partial<TaskSettings> = {};

  constructor() {
    this.loadAll();
    inject(LiveUpdatesService).on(['settings'], () => this.reloadFromServer());
  }

  private loadAll() {
    void this.loadCalendarName();
    void this.loadTimeSettings();
    void this.loadWeatherSettings();
    void this.loadCountdownSettings();
    void this.loadTaskSettings();
    void this.loadSleepSettings();
  }

  /**
   * Settings changed on another screen: takes what is saved now, the settings edited here included, since their
   * saves are done. Waits while this screen still has its own change to save, which would otherwise be overwritten.
   */
  private reloadFromServer() {
    if (this.timers.size || this.savesInFlight) {
      setTimeout(() => this.reloadFromServer(), SAVE_DELAY_MS * 2);
      return;
    }
    this.edited.clear();
    this.loadAll();
  }

  /** Pass one of SLEEP_AFTER_MINUTES; 0 so the calendar never falls asleep by itself. */
  setSleepAfterMinutes(minutes: number) {
    if (!SLEEP_AFTER_MINUTES.includes(minutes)) return;
    this.edited.add('sleep_after_minutes');
    this.sleepAfterMinutes.set(minutes);
    this.debounce('sleep', () =>
      this.save('/api/settings/slideshow', 'PATCH', { sleep_after_minutes: minutes }, this.sleepSaveError),
    );
  }

  /** Shows the name right away and saves it once typing pauses. */
  setCalendarName(name: string) {
    this.edited.add('calendar_name');
    this.calendarName.set(name);
    this.debounce('calendar_name', () =>
      this.save('/api/settings/calendar-name', 'PUT', { name: this.calendarName() }, this.saveError),
    );
  }

  /** Pass a zone name the browser knows (see canonicalTimeZone), or '' for the device's zone. */
  setTimeZone(zone: string) {
    this.edited.add('time_zone');
    this.timeZone.set(zone);
    this.pendingTime.time_zone = zone;
    this.debounce('time', () => this.saveTime());
  }

  setTimeFormat(format: TimeFormat) {
    this.edited.add('time_format');
    this.timeFormat.set(format);
    this.pendingTime.time_format = format;
    this.debounce('time', () => this.saveTime());
  }

  setWeatherEnabled(enabled: boolean) {
    this.edited.add('weather_enabled');
    this.weatherEnabled.set(enabled);
    this.pendingWeather.enabled = enabled;
    this.debounce('weather', () => this.saveWeather());
  }

  setWeatherUnits(units: WeatherUnits) {
    this.edited.add('weather_units');
    this.weatherUnits.set(units);
    this.pendingWeather.units = units;
    this.debounce('weather', () => this.saveWeather());
  }

  setWeatherLocation(location: WeatherLocation | null) {
    this.edited.add('weather_location');
    this.weatherLocation.set(location);
    this.pendingWeather.location = location;
    this.debounce('weather', () => this.saveWeather());
  }

  setCountdownCycleSeconds(seconds: CountdownCycleSeconds) {
    this.edited.add('countdown_cycle_seconds');
    this.countdownCycleSeconds.set(seconds);
    this.pendingCountdown.cycle_seconds = seconds;
    this.debounce('countdown', () => this.saveCountdown());
  }

  /** Pass HH:MM. */
  setCountdownPopupTime(time: string) {
    if (!POPUP_TIME.test(time)) return;
    this.edited.add('countdown_popup_time');
    this.countdownPopupTime.set(time);
    this.pendingCountdown.popup_time = time;
    this.debounce('countdown', () => this.saveCountdown());
  }

  setCompletedTasks(mode: CompletedTasksMode) {
    this.edited.add('completed_tasks');
    this.completedTasks.set(mode);
    this.pendingTasks.completed_tasks = mode;
    this.debounce('tasks', () => this.saveTasks());
  }

  setTaskBoardOrder(order: number[]) {
    this.edited.add('board_order');
    this.taskBoardOrder.set(order);
    this.pendingTasks.board_order = order;
    this.debounce('tasks', () => this.saveTasks());
  }

  setUpForGrabs(on: boolean) {
    this.edited.add('up_for_grabs');
    this.upForGrabs.set(on);
    this.pendingTasks.up_for_grabs = on;
    this.debounce('tasks', () => this.saveTasks());
  }

  setUpForGrabsName(name: string) {
    this.edited.add('up_for_grabs_name');
    this.upForGrabsName.set(name);
    this.pendingTasks.up_for_grabs_name = name;
    this.debounce('tasks', () => this.saveTasks());
  }

  setHoneyDo(on: boolean) {
    this.edited.add('honey_do');
    this.honeyDo.set(on);
    this.pendingTasks.honey_do = on;
    this.debounce('tasks', () => this.saveTasks());
  }

  setHoneyDoName(name: string) {
    this.edited.add('honey_do_name');
    this.honeyDoName.set(name);
    this.pendingTasks.honey_do_name = name;
    this.debounce('tasks', () => this.saveTasks());
  }

  /** Turns asking for the star PIN on or off. It can only be on once a PIN has been made (see createStarPin). */
  setStarPin(on: boolean) {
    if (on && !this.starPinSet()) return;
    this.edited.add('star_pin');
    this.starPin.set(on);
    this.pendingTasks.star_pin = on;
    this.debounce('tasks', () => this.saveTasks());
  }

  /** Makes (or replaces) the star PIN and turns asking for it on. Throws when the server refuses it. */
  async createStarPin(pin: string) {
    const saved = await this.api.send<TaskSettings>('PUT', '/api/settings/star-pin', { pin });
    this.edited.add('star_pin');
    this.starPin.set(saved.star_pin);
    this.starPinSet.set(saved.star_pin_set);
  }

  /** True when the PIN is the star PIN. Throws when the server can't be asked. */
  async checkStarPin(pin: string): Promise<boolean> {
    const { ok } = await this.api.send<{ ok: boolean }>('POST', '/api/settings/star-pin/check', { pin });
    return ok;
  }

  /** Two seasons start on the same day: the server would refuse that, so it isn't saved until it is fixed. */
  readonly seasonsClash = computed(() => new Set(Object.values(this.seasonStarts())).size < SEASONS.length);

  /** Moves one season's start (MM-DD). */
  setSeasonStart(season: Season, monthDay: string) {
    this.edited.add('seasons');
    const starts = { ...this.seasonStarts(), [season]: monthDay };
    this.seasonStarts.set(starts);
    if (this.seasonsClash()) {
      // Sending it would fail the other task settings saved along with it
      delete this.pendingTasks.seasons;
      return;
    }
    this.pendingTasks.seasons = starts;
    this.debounce('tasks', () => this.saveTasks());
  }

  setTaskHiddenProfiles(ids: number[]) {
    this.edited.add('hidden_profiles');
    this.taskHiddenProfiles.set(ids);
    this.pendingTasks.hidden_profiles = ids;
    this.debounce('tasks', () => this.saveTasks());
  }

  private debounce(key: string, run: () => Promise<void>) {
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        void run();
      }, SAVE_DELAY_MS),
    );
  }

  private saveTime() {
    // Only send what the user changed, so a setting that hasn't loaded yet is never overwritten
    const changes = this.pendingTime;
    this.pendingTime = {};
    return this.save('/api/settings/time', 'PATCH', changes, this.timeSaveError);
  }

  private saveWeather() {
    // Only send what the user changed, so a setting that hasn't loaded yet is never overwritten
    const changes = this.pendingWeather;
    this.pendingWeather = {};
    return this.save('/api/settings/weather', 'PATCH', changes, this.weatherSaveError);
  }

  private saveCountdown() {
    const changes = this.pendingCountdown;
    this.pendingCountdown = {};
    return this.save('/api/settings/countdown', 'PATCH', changes, this.countdownSaveError);
  }

  private saveTasks() {
    const changes = this.pendingTasks;
    this.pendingTasks = {};
    return this.save('/api/settings/tasks', 'PATCH', changes, this.taskSaveError);
  }

  private async loadSleepSettings() {
    try {
      const saved = await this.api.get<SleepSettings>('/api/settings/slideshow');
      if (!this.edited.has('sleep_after_minutes') && SLEEP_AFTER_MINUTES.includes(saved.sleep_after_minutes)) {
        this.sleepAfterMinutes.set(saved.sleep_after_minutes);
      }
    } catch {
      // Backend unreachable: the calendar stays awake
    }
  }

  private async loadTaskSettings() {
    try {
      const saved = await this.api.get<TaskSettings>('/api/settings/tasks');
      if (!this.edited.has('completed_tasks') && COMPLETED_TASKS_MODES.includes(saved.completed_tasks)) {
        this.completedTasks.set(saved.completed_tasks);
      }
      if (!this.edited.has('board_order') && Array.isArray(saved.board_order)) {
        this.taskBoardOrder.set(saved.board_order);
      }
      if (!this.edited.has('up_for_grabs') && typeof saved.up_for_grabs === 'boolean') {
        this.upForGrabs.set(saved.up_for_grabs);
      }
      if (!this.edited.has('up_for_grabs_name') && typeof saved.up_for_grabs_name === 'string') {
        this.upForGrabsName.set(saved.up_for_grabs_name || DEFAULT_UP_FOR_GRABS_NAME);
      }
      if (!this.edited.has('honey_do') && typeof saved.honey_do === 'boolean') {
        this.honeyDo.set(saved.honey_do);
      }
      if (!this.edited.has('honey_do_name') && typeof saved.honey_do_name === 'string') {
        this.honeyDoName.set(saved.honey_do_name || DEFAULT_HONEY_DO_NAME);
      }
      if (!this.edited.has('seasons') && saved.seasons && SEASONS.every((s) => typeof saved.seasons[s] === 'string')) {
        this.seasonStarts.set(saved.seasons);
      }
      if (typeof saved.star_pin_set === 'boolean') this.starPinSet.set(saved.star_pin_set);
      if (!this.edited.has('star_pin') && typeof saved.star_pin === 'boolean') this.starPin.set(saved.star_pin);
      if (!this.edited.has('hidden_profiles') && Array.isArray(saved.hidden_profiles)) {
        this.taskHiddenProfiles.set(saved.hidden_profiles);
        this.adoptBrowserHiddenProfiles(saved.hidden_profiles);
      }
    } catch {
      // Backend unreachable: completed tasks stay hidden
    } finally {
      this.taskSettingsLoaded.set(true);
    }
  }

  /**
   * The task filter used to be kept in this browser only. If it holds a choice and the server has none yet, the
   * choice moves to the server, and the browser's copy is dropped either way.
   */
  private adoptBrowserHiddenProfiles(onServer: number[]) {
    const key = 'hl-task-hidden-profiles';
    try {
      const old: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      localStorage.removeItem(key);
      if (onServer.length === 0 && Array.isArray(old) && old.length && old.every(Number.isInteger)) {
        this.setTaskHiddenProfiles(old as number[]);
      }
    } catch {
      // storage is blocked or holds something else: nothing to move
    }
  }

  private async loadCountdownSettings() {
    try {
      const saved = await this.api.get<CountdownSettings>('/api/settings/countdown');
      if (!this.edited.has('countdown_cycle_seconds') && COUNTDOWN_CYCLE_SECONDS.includes(saved.cycle_seconds)) {
        this.countdownCycleSeconds.set(saved.cycle_seconds);
      }
      if (!this.edited.has('countdown_popup_time') && POPUP_TIME.test(saved.popup_time ?? '')) {
        this.countdownPopupTime.set(saved.popup_time);
      }
    } catch {
      // Backend unreachable: keep the defaults
    } finally {
      this.countdownSettingsLoaded.set(true);
    }
  }

  private async loadCalendarName() {
    try {
      const { name } = await this.api.get<{ name: string }>('/api/settings/calendar-name');
      // Don't overwrite something the user already started typing
      if (!this.edited.has('calendar_name')) this.calendarName.set(name);
    } catch {
      // Backend unreachable: keep the default name
    }
  }

  private async loadTimeSettings() {
    try {
      const saved = await this.api.get<TimeSettings>('/api/settings/time');
      if (!this.edited.has('time_zone')) this.timeZone.set(saved.time_zone);
      if (!this.edited.has('time_format')) this.timeFormat.set(saved.time_format === '24' ? '24' : '12');
    } catch {
      // Backend unreachable: use the device's zone and 12-hour time
    }
  }

  private async loadWeatherSettings() {
    try {
      const saved = await this.api.get<WeatherSettings>('/api/settings/weather');
      if (!this.edited.has('weather_enabled')) this.weatherEnabled.set(saved.enabled);
      if (!this.edited.has('weather_units')) this.weatherUnits.set(saved.units === 'metric' ? 'metric' : 'imperial');
      if (!this.edited.has('weather_location')) this.weatherLocation.set(saved.location);
    } catch {
      // Backend unreachable: weather stays off until it comes back
    }
  }

  private async save(url: string, method: 'PUT' | 'PATCH', body: unknown, error: WritableSignal<string | null>) {
    this.savesInFlight++;
    try {
      await this.api.send(method, url, body);
      error.set(null);
    } catch (err) {
      // Shown next to the setting; ApiClient also reports it when the server is down or broke
      error.set(err instanceof Error ? err.message : 'Could not save');
    } finally {
      this.savesInFlight--;
    }
  }
}

import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { inTimeWindow } from '../utils/time-utils';
import { AppSettingsService } from './app-settings.service';
import { AutoSleepService, IDLE_BEFORE_SLEEP_MS } from './auto-sleep.service';

const at = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));

describe('inTimeWindow', () => {
  it('handles a window that runs past midnight', () => {
    expect(inTimeWindow(at('22:59'), '23:00', '06:00')).toBe(false);
    expect(inTimeWindow(at('23:00'), '23:00', '06:00')).toBe(true);
    expect(inTimeWindow(at('02:30'), '23:00', '06:00')).toBe(true);
    expect(inTimeWindow(at('06:00'), '23:00', '06:00')).toBe(false);
  });

  it('handles a window within one day', () => {
    expect(inTimeWindow(at('13:00'), '12:30', '14:00')).toBe(true);
    expect(inTimeWindow(at('14:00'), '12:30', '14:00')).toBe(false);
  });

  it('is never in a window with a blank end', () => {
    expect(inTimeWindow(at('02:00'), '23:00', '')).toBe(false);
    expect(inTimeWindow(at('02:00'), '', '06:00')).toBe(false);
  });
});

describe('AutoSleepService', () => {
  let service: AutoSleepService;
  let settings: AppSettingsService;
  let router: Router;
  let url: string;
  let navigate: ReturnType<typeof vi.fn>;

  /** A moment on some day at HH:MM, in this device's zone (the zone the settings fall back to). */
  const time = (hhmm: string) => new Date(2026, 11, 17, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
    TestBed.configureTestingModule({ providers: [provideRouter([])] });
    service = TestBed.inject(AutoSleepService);
    settings = TestBed.inject(AppSettingsService);
    router = TestBed.inject(Router);
    url = '/calendar';
    vi.spyOn(router, 'url', 'get').mockImplementation(() => url);
    navigate = vi.fn((to: string) => {
      url = to;
      return Promise.resolve(true);
    });
    vi.spyOn(router, 'navigateByUrl').mockImplementation(navigate as never);
    settings.sleepStart.set('23:00');
    settings.sleepEnd.set('06:00');
  });

  afterEach(() => vi.unstubAllGlobals());

  it('falls asleep in the window and wakes back to the same page after it', () => {
    service.check(time('22:00'));
    expect(navigate).not.toHaveBeenCalled();
    service.check(time('23:00'));
    expect(navigate).toHaveBeenLastCalledWith('/sleep');
    service.check(time('06:00'));
    expect(navigate).toHaveBeenLastCalledWith('/calendar');
  });

  it('never sleeps with no window', () => {
    settings.sleepEnd.set('');
    service.check(time('02:00'));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('lets someone use it during the window, then sleeps again once left alone', () => {
    service.check(time('23:00'));
    url = '/tasks'; // woken up
    const touchedAt = time('02:00');
    // start() records touches through document listeners; it isn't running here, so record one directly
    (service as unknown as { lastActivity: number }).lastActivity = touchedAt.getTime();
    service.check(new Date(touchedAt.getTime() + 60_000));
    expect(url).toBe('/tasks');
    service.check(new Date(touchedAt.getTime() + IDLE_BEFORE_SLEEP_MS));
    expect(url).toBe('/sleep');
  });

  it("doesn't wake a sleep screen someone opened by hand outside the window", () => {
    url = '/sleep';
    service.check(time('15:00'));
    expect(navigate).not.toHaveBeenCalled();
  });
});

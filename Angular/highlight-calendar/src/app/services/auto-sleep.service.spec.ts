import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { AppSettingsService } from './app-settings.service';
import { AutoSleepService } from './auto-sleep.service';

describe('AutoSleepService', () => {
  let service: AutoSleepService;
  let settings: AppSettingsService;
  let router: Router;
  let url: string;
  let navigate: ReturnType<typeof vi.fn>;
  let touchedAt: number;

  const minutesLater = (minutes: number) => new Date(touchedAt + minutes * 60_000);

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
    // start() records touches through document listeners; it isn't running here, so record one directly
    touchedAt = new Date(2026, 11, 17, 9, 0).getTime();
    (service as unknown as { lastActivity: number }).lastActivity = touchedAt;
    settings.sleepAfterMinutes.set(30);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('falls asleep once left alone for the chosen time', () => {
    service.check(minutesLater(29));
    expect(navigate).not.toHaveBeenCalled();
    service.check(minutesLater(30));
    expect(navigate).toHaveBeenLastCalledWith('/sleep');
  });

  it('never sleeps when set to never', () => {
    settings.sleepAfterMinutes.set(0);
    service.check(minutesLater(24 * 60));
    expect(navigate).not.toHaveBeenCalled();
  });

  it('waits the full time again after a touch', () => {
    (service as unknown as { lastActivity: number }).lastActivity = minutesLater(20).getTime();
    service.check(minutesLater(40));
    expect(navigate).not.toHaveBeenCalled();
    service.check(minutesLater(50));
    expect(navigate).toHaveBeenLastCalledWith('/sleep');
  });

  it("doesn't navigate when the sleep screen is already showing", () => {
    url = '/sleep';
    service.check(minutesLater(60));
    expect(navigate).not.toHaveBeenCalled();
  });
});

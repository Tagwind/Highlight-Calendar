import { TestBed } from '@angular/core/testing';
import { TimerService } from './timer.service';

describe('TimerService', () => {
  let service: TimerService;
  let now: number;

  beforeEach(() => {
    localStorage.clear();
    now = new Date(2026, 11, 20, 17, 0).getTime();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    TestBed.configureTestingModule({});
    service = TestBed.inject(TimerService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const later = (ms: number) => (now += ms);

  it('counts down from the time it was set to', () => {
    const t = service.add('Pasta', 10 * 60_000)!;
    later(4 * 60_000);
    service.tick();
    expect(service.remaining(service.timers()[0])).toBe(6 * 60_000);
    expect(t.name).toBe('Pasta');
  });

  it('rings when it reaches zero, and not before', () => {
    service.add('Eggs', 5_000);
    later(4_999);
    service.tick();
    expect(service.ringing()).toEqual([]);
    later(1);
    service.tick();
    expect(service.ringing().map((t) => t.name)).toEqual(['Eggs']);
  });

  it('keeps several timers apart', () => {
    service.add('Rice', 20_000);
    service.add('Peas', 5_000);
    later(6_000);
    service.tick();
    expect(service.ringing().map((t) => t.name)).toEqual(['Peas']);
    expect(service.remaining(service.timers()[0])).toBe(14_000);
  });

  it('names a nameless timer Timer, then Timer 2', () => {
    service.add('  ', 60_000);
    service.add('', 60_000);
    expect(service.timers().map((t) => t.name)).toEqual(['Timer', 'Timer 2']);
  });

  it('stands still while paused', () => {
    const { id } = service.add('Bread', 60_000)!;
    later(10_000);
    service.pause(id);
    later(5 * 60_000);
    service.tick();
    expect(service.ringing()).toEqual([]);
    service.resume(id);
    later(49_000);
    service.tick();
    expect(service.remaining(service.timers()[0])).toBe(1_000);
  });

  it('gives a ringing timer another minute', () => {
    const { id } = service.add('Tea', 1_000)!;
    later(1_000);
    service.tick();
    service.addTime(id, 60_000);
    expect(service.ringing()).toEqual([]);
    expect(service.remaining(service.timers()[0])).toBe(60_000);
  });

  it('removes timers when they are done', () => {
    service.add('A', 1_000);
    service.add('B', 1_000);
    service.add('C', 60_000);
    later(1_000);
    service.tick();
    service.dismissAll();
    expect(service.timers().map((t) => t.name)).toEqual(['C']);
  });

  it('remembers them after a reload, and rings one that ran out meanwhile', () => {
    service.add('Roast', 60_000);
    TestBed.resetTestingModule();
    later(2 * 60_000);
    const reloaded = TestBed.inject(TimerService);
    reloaded.tick();
    expect(reloaded.ringing().map((t) => t.name)).toEqual(['Roast']);
  });
});

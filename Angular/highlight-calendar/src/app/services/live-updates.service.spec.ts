import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CLIENT_ID, LiveUpdatesService } from './live-updates.service';

/** Stands in for the browser's EventSource: the test opens, drops and feeds it by hand. */
class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static all: FakeEventSource[] = [];

  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }

  open() {
    this.readyState = FakeEventSource.OPEN;
    this.onopen?.();
  }

  send(topics: string[], by: string | null = 'another-tab') {
    this.onmessage?.({ data: JSON.stringify({ topics, by }) });
  }

  /** The connection dropped; `gaveUp` when the browser won't retry by itself (the server refused, e.g. 503). */
  fail(gaveUp = false) {
    this.readyState = gaveUp ? FakeEventSource.CLOSED : FakeEventSource.CONNECTING;
    this.onerror?.();
  }

  close() {
    this.readyState = FakeEventSource.CLOSED;
  }

  static latest() {
    return FakeEventSource.all[FakeEventSource.all.length - 1];
  }
}

describe('LiveUpdatesService', () => {
  let service: LiveUpdatesService;
  let tasks: ReturnType<typeof vi.fn<() => void>>;
  let events: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.all = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    service = TestBed.inject(LiveUpdatesService);
    tasks = vi.fn<() => void>();
    events = vi.fn<() => void>();
    runInInjectionContext(TestBed.inject(Injector), () => {
      service.on(['tasks', 'rewards'], tasks);
      service.on(['events'], events);
    });
    service.start();
    FakeEventSource.latest().open();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('listens on the change stream', () => {
    expect(FakeEventSource.all.map((s) => s.url)).toEqual(['/api/changes/stream']);
    expect(service.connected()).toBe(true);
  });

  it('reloads what depends on a change made elsewhere', () => {
    FakeEventSource.latest().send(['rewards']);
    vi.advanceTimersByTime(300);
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(events).not.toHaveBeenCalled();
  });

  it('reloads once for changes arriving together', () => {
    const stream = FakeEventSource.latest();
    stream.send(['tasks']);
    stream.send(['rewards', 'tasks']);
    stream.send(['events']);
    vi.advanceTimersByTime(300);
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it("skips this tab's own changes, which it already shows", () => {
    FakeEventSource.latest().send(['tasks'], CLIENT_ID);
    vi.advanceTimersByTime(300);
    expect(tasks).not.toHaveBeenCalled();
  });

  it('reloads everything when told it fell behind', () => {
    FakeEventSource.latest().send(['*'], null);
    vi.advanceTimersByTime(300);
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it('reloads everything once back after a drop, since changes meanwhile were missed', () => {
    const stream = FakeEventSource.latest();
    stream.fail();
    expect(service.connected()).toBe(false);
    stream.open(); // the browser reconnected by itself
    vi.advanceTimersByTime(300);
    expect(tasks).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledTimes(1);
  });

  it('tries again later when the browser gives up on the stream', () => {
    FakeEventSource.latest().fail(true);
    expect(FakeEventSource.all).toHaveLength(1);
    vi.advanceTimersByTime(15_000);
    expect(FakeEventSource.all).toHaveLength(2);
    FakeEventSource.latest().open();
    vi.advanceTimersByTime(300);
    expect(tasks).toHaveBeenCalledTimes(1);
  });

  it('stops calling a listener once it is destroyed', () => {
    const injector = Injector.create({ providers: [], parent: TestBed.inject(Injector) });
    const later = vi.fn<() => void>();
    runInInjectionContext(injector, () => service.on(['lists'], later));
    injector.destroy();
    FakeEventSource.latest().send(['lists']);
    vi.advanceTimersByTime(300);
    expect(later).not.toHaveBeenCalled();
  });

  it('ignores a message it cannot read', () => {
    FakeEventSource.latest().onmessage?.({ data: 'not json' });
    vi.advanceTimersByTime(300);
    expect(tasks).not.toHaveBeenCalled();
  });
});

import { TestBed } from '@angular/core/testing';
import { ApiClient, ApiError } from './api-client';
import { NotificationService } from './notification.service';
import { ToastService } from './toast.service';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('ApiClient', () => {
  let api: ApiClient;
  let toasts: ToastService;
  let notifications: NotificationService;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); // toasts time out; intervals are left alone
    fetchMock = vi.fn().mockResolvedValue(answer(200, [])); // NotificationService loads its list on start
    vi.stubGlobal('fetch', fetchMock);
    TestBed.configureTestingModule({});
    api = TestBed.inject(ApiClient);
    toasts = TestBed.inject(ToastService);
    notifications = TestBed.inject(NotificationService);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns the parsed answer', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true }));
    expect(await api.get('/api/x')).toEqual({ ok: true });
    expect(toasts.items()).toEqual([]);
  });

  it('leaves a 4xx to the caller, with the server message', async () => {
    fetchMock.mockResolvedValueOnce(answer(400, { error: 'end must be after start' }));
    const err = await api.send('POST', '/api/events', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('end must be after start');
    expect((err as ApiError).reported).toBe(false);
    expect(toasts.items()).toEqual([]);
  });

  it('reports a server error once in a while, as a toast and a notification', async () => {
    fetchMock.mockResolvedValue(answer(500, { error: 'Something went wrong on the server.' }));
    const err = await api.get('/api/events?start=1').catch((e: unknown) => e);
    expect((err as ApiError).reported).toBe(true);
    await api.get('/api/events?start=2').catch((e: unknown) => e); // a poll repeating the same failure
    expect(toasts.items().length).toBe(1);
    expect(toasts.items()[0].description).toContain('GET /api/events');
    expect(notifications.items().filter((n) => n.id < 0).length).toBe(1);
  });

  it('says once that the server is unreachable, and clears it when it is back', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    await api.get('/api/a').catch((e: unknown) => e);
    await api.get('/api/b').catch((e: unknown) => e);
    expect(toasts.items().map((t) => t.title)).toEqual(["Can't reach the calendar server"]);
    expect(notifications.items().some((n) => n.title === "Can't reach the calendar server" && !n.expires)).toBe(true);

    fetchMock.mockResolvedValue(answer(200, []));
    await api.get('/api/a');
    expect(toasts.items().map((t) => t.kind)).toEqual(['success']);
    expect(notifications.items().some((n) => n.title === "Can't reach the calendar server")).toBe(false);
  });

  it("doesn't report a cancelled request", async () => {
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    await api.get('/api/a', { signal: controller.signal }).catch((e: unknown) => e);
    expect(toasts.items()).toEqual([]);
  });

  it('drops toasts after their time', async () => {
    toasts.show({ title: 'Saved', kind: 'success' });
    vi.advanceTimersByTime(6_001);
    expect(toasts.items()).toEqual([]);
  });
});

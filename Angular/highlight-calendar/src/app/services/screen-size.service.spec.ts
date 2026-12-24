import { TestBed } from '@angular/core/testing';
import { DisplaySettings, ScreenSizeService } from './screen-size.service';

describe('ScreenSizeService', () => {
  let saved: DisplaySettings;
  let patches: unknown[];
  let fail: boolean;

  const settle = () => new Promise((resolve) => setTimeout(resolve));

  beforeEach(() => {
    saved = { scale: 100, scales: [100, 110, 125, 150], wall_screen: true };
    patches = [];
    fail = false;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/settings/display' && init?.method === 'PATCH') {
        if (fail) return Response.json({ error: 'scale must be one of 100, 110, 125, 150' }, { status: 400 });
        const body = JSON.parse(init.body as string);
        patches.push(body);
        saved = { ...saved, scale: body.scale };
        return Response.json({ ...saved, restarted: true });
      }
      return Response.json(saved);
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('loads the size, and saves a new one, which reopens the wall screen', async () => {
    const service = TestBed.inject(ScreenSizeService);
    await settle();
    expect(service.settings()?.scale).toBe(100);

    await service.setScale(125);
    expect(patches).toEqual([{ scale: 125 }]);
    expect(service.settings()?.scale).toBe(125);
    expect(service.reopening()).toBe(true);

    await service.setScale(125); // the same size: nothing to send
    expect(patches.length).toBe(1);
  });

  it('goes back to the saved size when saving fails', async () => {
    const service = TestBed.inject(ScreenSizeService);
    await settle();
    fail = true;
    await service.setScale(150);
    expect(service.settings()?.scale).toBe(100);
    expect(service.saveError()).toContain('scale must be one of');
  });
});

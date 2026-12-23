import { ComponentFixture, TestBed } from '@angular/core/testing';
import { HolidayOverlayService, OverlaySettings } from '../../../services/holiday-overlay.service';
import { OVERLAYS } from '../../../utils/holiday-overlays';
import { HolidayOverlaysPanel } from './holiday-overlays-panel';

describe('HolidayOverlaysPanel', () => {
  let fixture: ComponentFixture<HolidayOverlaysPanel>;
  let saved: OverlaySettings;
  let patches: unknown[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const toggle = (label: string) => el().querySelector<HTMLElement>(`[role="switch"][aria-label="${label}"]`)!;
  const button = (text: string) =>
    [...el().querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text);

  beforeEach(async () => {
    saved = {
      enabled: true,
      overlays: Object.fromEntries(OVERLAYS.map((o) => [o.name, true])) as OverlaySettings['overlays'],
    };
    patches = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/settings/overlays' && init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string);
        patches.push(body);
        saved = {
          enabled: body.enabled ?? saved.enabled,
          overlays: { ...saved.overlays, ...(body.overlays ?? {}) },
        };
      }
      return Response.json(saved);
    });
    await TestBed.configureTestingModule({ imports: [HolidayOverlaysPanel] }).compileComponents();
    fixture = TestBed.createComponent(HolidayOverlaysPanel);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('lists each overlay with its dates, and switches one off', async () => {
    expect(el().textContent).toContain('Dec 1 – 26');
    expect(el().textContent).toContain('Dec 31 – Jan 1');
    expect(el().textContent).toContain("Valentine's Day");
    expect(el().textContent).toContain('Thanksgiving');
    expect(toggle('Christmas overlay').getAttribute('aria-checked')).toBe('true');

    toggle('Christmas overlay').click();
    await settle();
    expect(patches).toEqual([{ overlays: { christmas: false } }]);
    expect(toggle('Christmas overlay').getAttribute('aria-checked')).toBe('false');
    expect(toggle('New Year overlay').getAttribute('aria-checked')).toBe('true');
  });

  it('switches them all off, which shows each one off', async () => {
    toggle('Holiday overlays').click();
    await settle();
    expect(patches).toEqual([{ enabled: false }]);
    expect(toggle('Christmas overlay').getAttribute('aria-checked')).toBe('false');
    expect(toggle('New Year overlay').getAttribute('aria-checked')).toBe('false');
  });

  it('previews an overlay on this screen, and stops it', async () => {
    const service = TestBed.inject(HolidayOverlayService);
    button('Preview')!.click(); // the first in the list: New Year
    await settle();
    expect(service.preview()).toBe('new_year');
    button('Stop the preview')!.click();
    await settle();
    expect(service.preview()).toBeNull();
  });

  it('stops the preview when Settings is left', async () => {
    const service = TestBed.inject(HolidayOverlayService);
    button('Preview')!.click();
    await settle();
    expect(service.preview()).toBe('new_year');
    fixture.destroy();
    expect(service.preview()).toBeNull();
  });
});

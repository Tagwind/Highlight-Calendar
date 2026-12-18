import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { SlideshowPhotos } from '../../models';
import { Sleep } from './sleep';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('Sleep', () => {
  let fixture: ComponentFixture<Sleep>;
  let photos: SlideshowPhotos | { error: string };
  let status: number;

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };

  beforeEach(async () => {
    status = 200;
    photos = { folder: '', seconds: 10, no_repeats: true, sleep_start: '', sleep_end: '', count: 0, photos: [] };
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        if (url.startsWith('/api/slideshow/photos')) return Promise.resolve(answer(status, photos));
        if (url === '/api/settings/time') return Promise.resolve(answer(200, { time_zone: '', time_format: '12' }));
        return Promise.resolve(answer(200, {}));
      }),
    );
    // jsdom loads no images: each one "decodes" straight away
    Object.defineProperty(HTMLImageElement.prototype, 'decode', {
      configurable: true,
      value: () => Promise.resolve(),
    });

    await TestBed.configureTestingModule({
      imports: [Sleep],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  afterEach(() => vi.unstubAllGlobals());

  async function create() {
    fixture = TestBed.createComponent(Sleep);
    await settle();
  }

  it('asks for a folder when none is chosen', async () => {
    await create();
    expect(el().textContent).toContain('Choose a photo folder in Settings');
    expect(el().querySelector('.slide')).toBeNull();
  });

  it('shows the photos, with each path made safe for a URL', async () => {
    photos = { folder: 'Z:\\Photos', seconds: 10, no_repeats: true, sleep_start: '', sleep_end: '', count: 1, photos: ['2025/Christmas/tree #1.jpg'] };
    await create();
    const img = el().querySelector<HTMLImageElement>('.slide__photo');
    expect(img?.getAttribute('src')).toBe('/api/slideshow/photo/2025/Christmas/tree%20%231.jpg');
  });

  it("says so when the folder can't be opened", async () => {
    status = 404;
    photos = { error: "Can't open the photo folder Z:\\Photos." };
    await create();
    expect(el().querySelector('[role="alert"]')?.textContent).toContain("Can't open the photo folder");
  });

  it('wakes up when touched', async () => {
    await create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    el().click();
    expect(navigate).toHaveBeenCalledWith('/home');
  });
});

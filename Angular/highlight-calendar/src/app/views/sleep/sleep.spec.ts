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
    photos = {
      folder: 'Z:\\Photos',
      seconds: 10,
      no_repeats: true,
      sleep_start: '',
      sleep_end: '',
      count: 1,
      photos: ['2025/Christmas/tree #1.jpg'],
    };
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

  /** A press from x1 to x2, as a finger or mouse makes it (jsdom has no PointerEvent: MouseEvent carries the same). */
  function swipe(x1: number, x2: number) {
    el().dispatchEvent(new MouseEvent('pointerdown', { clientX: x1, clientY: 300, bubbles: true }));
    el().dispatchEvent(new MouseEvent('pointerup', { clientX: x2, clientY: 300, bubbles: true }));
    el().dispatchEvent(new MouseEvent('click', { clientX: x2, clientY: 300, bubbles: true }));
  }

  const shownPhoto = () => [...el().querySelectorAll('.slide__photo')].at(-1)?.getAttribute('src');

  it('skips to the next photo on a swipe left, the right arrow or the next button, without waking', async () => {
    photos = {
      folder: 'P',
      seconds: 300,
      no_repeats: true,
      sleep_start: '',
      sleep_end: '',
      count: 4,
      photos: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'],
    };
    await create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    expect(shownPhoto()).toBe('/api/slideshow/photo/a.jpg');

    swipe(500, 300);
    await settle();
    expect(shownPhoto()).toBe('/api/slideshow/photo/b.jpg');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    await settle();
    expect(shownPhoto()).toBe('/api/slideshow/photo/c.jpg');

    el().querySelector<HTMLButtonElement>('button.arrow--next')!.click();
    await settle();
    expect(shownPhoto()).toBe('/api/slideshow/photo/d.jpg');

    expect(navigate).not.toHaveBeenCalled();

    swipe(300, 305); // a tap wakes
    expect(navigate).toHaveBeenCalledWith('/home');
  });

  it('goes back through photos already shown, then forward again before new ones', async () => {
    photos = {
      folder: 'P',
      seconds: 300,
      no_repeats: true,
      sleep_start: '',
      sleep_end: '',
      count: 3,
      photos: ['a.jpg', 'b.jpg', 'c.jpg'],
    };
    await create();
    const photo = (name: string) => `/api/slideshow/photo/${name}`;
    expect(el().querySelector('button.arrow--back')).toBeNull(); // nothing to go back to yet

    swipe(500, 300); // next: b
    await settle();
    swipe(500, 300); // next: c
    await settle();
    expect(shownPhoto()).toBe(photo('c.jpg'));

    swipe(300, 500); // back: b
    await settle();
    expect(shownPhoto()).toBe(photo('b.jpg'));
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })); // back: a
    await settle();
    expect(shownPhoto()).toBe(photo('a.jpg'));
    expect(el().querySelector('button.arrow--back')).toBeNull(); // the first photo: no further back

    el().querySelector<HTMLButtonElement>('button.arrow--next')!.click(); // forward replays b
    await settle();
    expect(shownPhoto()).toBe(photo('b.jpg'));
    el().querySelector<HTMLButtonElement>('button.arrow--back')!.click(); // and the back button works too
    await settle();
    expect(shownPhoto()).toBe(photo('a.jpg'));
  });

  it('wakes up when touched', async () => {
    await create();
    const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
    el().click();
    expect(navigate).toHaveBeenCalledWith('/home');
  });
});

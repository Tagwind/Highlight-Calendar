import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PhotoShareWizard } from './photo-share-wizard';

describe('PhotoShareWizard', () => {
  let fixture: ComponentFixture<PhotoShareWizard>;
  let calls: { url: string; method: string; body: unknown }[];
  let signIn: { status: number; body: unknown };

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!;
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;

  async function settle() {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  }

  const FOLDERS: Record<string, string[]> = { '': ['Family', 'Trips'], Family: ['2023', '2024'], 'Family/2024': [] };

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(async () => {
    calls = [];
    signIn = { status: 200, body: { host: '192.168.1.5', share: 'photos', folder: '', folders: FOLDERS[''] } };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url === '/api/slideshow/share/check') return Response.json(signIn.body, { status: signIn.status });
      if (url.startsWith('/api/slideshow/share/folders')) {
        const folder = new URL(url, 'http://x').searchParams.get('folder') ?? '';
        return Response.json({ folders: FOLDERS[folder] ?? [] });
      }
      if (url === '/api/slideshow/share' && method === 'PUT')
        return Response.json({ connected: true, host: '192.168.1.5', user: 'calendar', folder: 'x', count: 1234 });
      return Response.json({});
    });
    await TestBed.configureTestingModule({ imports: [PhotoShareWizard] }).compileComponents();
    fixture = TestBed.createComponent(PhotoShareWizard);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  function type(index: number, value: string) {
    const input = el().querySelectorAll('hl-text-input input')[index] as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  async function next() {
    button('Next').click();
    await settle();
  }

  async function signInStep() {
    await next();
    type(0, '\\\\192.168.1.5\\photos');
    type(1, 'calendar');
    type(2, 'secret');
    await settle();
  }

  it('stays on the sign-in step until every box is filled in and the share lets it in', async () => {
    await next();
    await next();
    expect(text()).toContain('Fill in the share, the username and the password.');
    expect(calls.filter((c) => c.url === '/api/slideshow/share/check')).toEqual([]);

    type(0, '\\\\192.168.1.5\\photos');
    type(1, 'calendar');
    type(2, 'wrong');
    signIn = { status: 400, body: { error: "The username or password isn't right for 192.168.1.5." } };
    await settle();
    await next();
    expect(text()).toContain("The username or password isn't right");
    expect(calls.find((c) => c.url === '/api/slideshow/share/check')?.body).toEqual({
      share: '\\\\192.168.1.5\\photos',
      user: 'calendar',
      password: 'wrong',
    });
  });

  it('browses into a folder, uses it, and reports how many photos it found', async () => {
    let found: number | undefined;
    fixture.componentInstance.finished.subscribe((n) => (found = n));
    await signInStep();
    await next();
    expect(text()).toContain('\\\\192.168.1.5\\photos');

    button('📁 Family').click();
    await settle();
    expect(text()).toContain('\\\\192.168.1.5\\photos\\Family');
    button('📁 2024').click();
    await settle();
    expect(text()).toContain('No folders inside this one.');
    button('Up').click();
    await settle();
    expect(text()).toContain('📁 2023');
    button('📁 2024').click();
    await settle();

    await next();
    expect(calls.find((c) => c.url === '/api/slideshow/share' && c.method === 'PUT')?.body).toEqual({
      share: 'photos',
      folder: 'Family/2024',
    });
    expect(text()).toContain('1,234');
    button('Done').click();
    await settle();
    expect(found).toBe(1234);
  });
});

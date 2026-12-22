import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GoogleSetupWizard } from './google-setup-wizard';

describe('GoogleSetupWizard', () => {
  let fixture: ComponentFixture<GoogleSetupWizard>;
  let puts: unknown[];
  let answer: { status: number; body: unknown };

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

  const status = {
    configured: false,
    source: null,
    client_id: null,
    redirect_uri: 'http://localhost:5000/auth/google/callback',
    connects_here: true,
  };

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
    puts = [];
    answer = { status: 200, body: { ...status, configured: true, source: 'settings', warning: null } };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/calendar-accounts/google/setup' && init?.method === 'PUT') {
        puts.push(JSON.parse(String(init.body)));
        return Response.json(answer.body, { status: answer.status });
      }
      if (url === '/api/calendar-accounts/google/setup') return Response.json(status);
      if (url === '/api/settings/setup')
        return Response.json({ complete: true, on_server: true, addresses: ['http://highlight-calendar.local:5000'] });
      return Response.json({});
    });
    await TestBed.configureTestingModule({ imports: [GoogleSetupWizard] }).compileComponents();
    fixture = TestBed.createComponent(GoogleSetupWizard);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  async function next(times = 1) {
    for (let i = 0; i < times; i++) {
      button('Next').click();
      await settle();
    }
  }

  it('suggests a computer for the Google Cloud part, and shows the redirect URI to paste', async () => {
    expect(text()).toContain('http://highlight-calendar.local:5000');
    await next(4);
    const copy = el().querySelector('hl-copy-field[ariaLabel="Redirect URI"] input') as HTMLInputElement;
    expect(copy.value).toBe('http://localhost:5000/auth/google/callback');
  });

  it("gives the Branding page's home page, privacy policy and domain to paste, so the app can be published", async () => {
    await next(3);
    const value = (label: string) =>
      (el().querySelector(`hl-copy-field[ariaLabel="${label}"] input`) as HTMLInputElement).value;
    expect(['Application home page', 'Application privacy policy link', 'Authorized domain'].map(value)).toEqual([
      'https://github.com/Tagwind/Highlight-Calendar',
      'https://github.com/Tagwind/Highlight-Calendar/blob/main/PRIVACY.md',
      'github.com',
    ]);
  });

  it('keeps the wizard on the key step until the server accepts the key, then offers to connect', async () => {
    await next(5);
    await next(); // no file yet
    expect(text()).toContain('Choose the file you downloaded');
    expect(puts).toEqual([]);

    button('Type it in').click();
    await settle();
    answer = { status: 400, body: { error: "Google doesn't accept that client ID and secret." } };
    const inputs = el().querySelectorAll('hl-text-input input');
    (inputs[0] as HTMLInputElement).value = '1-a.apps.googleusercontent.com';
    inputs[0].dispatchEvent(new Event('input'));
    (inputs[1] as HTMLInputElement).value = 'GOCSPX-x';
    inputs[1].dispatchEvent(new Event('input'));
    await settle();
    await next();
    expect(text()).toContain("Google doesn't accept");
    expect(puts).toEqual([{ client_id: '1-a.apps.googleusercontent.com', client_secret: 'GOCSPX-x' }]);

    answer = { status: 200, body: { ...status, configured: true, source: 'settings', warning: null } };
    await next();
    expect(text()).toContain('Google Calendar is set up');
    expect(button('Connect a Google calendar')).toBeTruthy();
  });
});

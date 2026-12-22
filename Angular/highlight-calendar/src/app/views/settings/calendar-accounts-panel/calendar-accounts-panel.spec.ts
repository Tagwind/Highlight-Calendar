import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CalendarProviderInfo } from '../../../models';
import { CalendarAccountsPanel } from './calendar-accounts-panel';

describe('CalendarAccountsPanel', () => {
  let fixture: ComponentFixture<CalendarAccountsPanel>;
  let providers: Partial<CalendarProviderInfo>[];

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!;

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  async function start() {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/calendar-accounts/providers') return Response.json(providers);
      if (url === '/api/calendar-accounts/google/setup')
        return Response.json({
          configured: providers.length > 0,
          source: providers.length ? 'settings' : null,
          client_id: null,
          redirect_uri: 'http://localhost:5000/auth/google/callback',
          connects_here: true,
        });
      return Response.json(url.startsWith('/api/settings') ? {} : []);
    });
    await TestBed.configureTestingModule({
      imports: [CalendarAccountsPanel],
      providers: [provideRouter([])],
    }).compileComponents();
    fixture = TestBed.createComponent(CalendarAccountsPanel);
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  }

  afterEach(() => vi.unstubAllGlobals());

  it('offers to connect a calendar where its sign-in works', async () => {
    providers = [{ key: 'google', label: 'Google Calendar', auth_type: 'oauth', connects_here: true }];
    await start();
    expect(text()).toContain('Connect a calendar');
    expect(text()).not.toContain('wall display');
  });

  it('says to connect Google on the wall display, without a button that would fail', async () => {
    providers = [{ key: 'google', label: 'Google Calendar', auth_type: 'oauth', connects_here: false }];
    await start();
    expect(text()).toContain('Connect Google Calendar on the wall display');
    expect(text()).not.toContain('Connect a calendar');
  });

  it('offers to set up Google Calendar when it has no key yet, instead of pointing at .env', async () => {
    providers = [];
    await start();
    expect(text()).toContain("Google Calendar isn't set up yet");
    expect(text()).not.toContain('.env');
    expect(text()).not.toContain('Connect a calendar');
    const button = [...el().querySelectorAll('button')].find((b) => b.textContent?.includes('Set up Google Calendar'));
    button!.click();
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    expect(el().querySelector('hl-google-setup-wizard')).toBeTruthy();
  });

  it('says the key is set up, with a way to set it up again', async () => {
    providers = [{ key: 'google', label: 'Google Calendar', auth_type: 'oauth', connects_here: true }];
    await start();
    expect(text()).toContain("Google Calendar's key is set up");
    expect(text()).toContain('Set it up again');
  });
});

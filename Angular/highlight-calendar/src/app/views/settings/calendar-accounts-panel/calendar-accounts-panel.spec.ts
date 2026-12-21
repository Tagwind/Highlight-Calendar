import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CalendarProviderInfo } from '../../../models';
import { CalendarAccountsPanel } from './calendar-accounts-panel';

describe('CalendarAccountsPanel', () => {
  let fixture: ComponentFixture<CalendarAccountsPanel>;
  let providers: Partial<CalendarProviderInfo>[];

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!;

  async function start() {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url === '/api/calendar-accounts/providers') return Response.json(providers);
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

  it('says when no calendar service is set up on the server', async () => {
    providers = [];
    await start();
    expect(text()).toContain('No calendar service is set up');
    expect(text()).toContain('SETUP_NOTES.md');
    expect(text()).not.toContain('Connect a calendar');
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { ConnectCalendarWizard } from './connect-calendar-wizard';
import { CalendarProviderInfo } from '../../../models';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const PROVIDERS: CalendarProviderInfo[] = [
  {
    key: 'google',
    label: 'Google Calendar',
    icon: 'google',
    auth_type: 'oauth',
    supports_write: true,
    fields: [],
    connects_here: true,
  },
  {
    key: 'dav',
    label: 'Test DAV',
    icon: '',
    auth_type: 'form',
    supports_write: false,
    connects_here: true,
    fields: [
      { name: 'username', label: 'Username', type: 'text' },
      { name: 'password', label: 'App password', type: 'password' },
    ],
  },
];

describe('ConnectCalendarWizard', () => {
  let fixture: ComponentFixture<ConnectCalendarWizard>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let connectAnswer: Response;
  /** How the server says a Google sign-in from this browser comes back. */
  let via: 'here' | 'forward' | 'paste';
  let signInState: Record<string, unknown>;
  let finishAnswer: Response;

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const button = (label: string) =>
    [...el().querySelectorAll<HTMLElement>('hl-button')].find((b) => b.textContent?.trim() === label);
  const click = async (label: string) => {
    const target = button(label);
    expect(target, `button ${label}`).toBeTruthy();
    target?.click();
    await settle();
  };
  const type = (id: string, value: string) => {
    const input = el().querySelector<HTMLInputElement>(`#${id}`);
    expect(input, id).toBeTruthy();
    if (!input) return;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

  beforeEach(async () => {
    connectAnswer = answer(201, { account_id: 7 });
    via = 'here';
    signInState = { state: 'waiting' };
    finishAnswer = answer(200, { account_id: 7 });
    fetchMock = vi.fn((url: string) => {
      if (url === '/api/calendar-accounts/providers') {
        return Promise.resolve(
          answer(
            200,
            PROVIDERS.map((p) => (p.auth_type === 'oauth' ? { ...p, connect_via: via } : p)),
          ),
        );
      }
      if (url === '/api/calendar-accounts/oauth/start') {
        return Promise.resolve(
          answer(200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?x', via, sign_in: 'abc' }),
        );
      }
      if (url === '/api/calendar-accounts/oauth/abc') return Promise.resolve(answer(200, signInState));
      if (url === '/api/calendar-accounts/oauth/finish') return Promise.resolve(finishAnswer);
      if (url === '/api/calendar-accounts/connect/dav') return Promise.resolve(connectAnswer);
      if (url === '/api/calendar-accounts?all=1') {
        return Promise.resolve(
          answer(200, [
            {
              id: 7,
              calendars: [
                { id: 1, calendar_id: 'home', summary: 'Home', sync_enabled: 0, synced_via: null },
                { id: 2, calendar_id: 'shared', summary: 'Shared', sync_enabled: 0, synced_via: 'kim@x' },
              ],
            },
          ]),
        );
      }
      if (url.startsWith('icons/')) return Promise.resolve(new Response('<svg></svg>'));
      return Promise.resolve(answer(200, []));
    });
    vi.stubGlobal('fetch', fetchMock);
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    await TestBed.configureTestingModule({
      imports: [ConnectCalendarWizard],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  /** Opens the wizard, as if the page's address ended in #`fragment`. */
  const open = async (fragment: string | null = null) => {
    if (fragment !== null) {
      TestBed.overrideProvider(ActivatedRoute, { useValue: { snapshot: { fragment } } });
    }
    fixture = TestBed.createComponent(ConnectCalendarWizard);
    fixture.detectChanges();
    await settle();
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  /** From a phone or computer: Google's sign-in opens in a new tab, and the wizard waits in this one. */
  const signInElsewhere = async () => {
    const tab = { location: { href: '' }, close: vi.fn() };
    const opened = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    await open();
    await click('Google Calendar');
    await click('Next');
    await click('Next');
    expect(opened).toHaveBeenCalledWith('', '_blank');
    expect(tab.location.href).toBe('https://accounts.google.com/o/oauth2/v2/auth?x');
    const sent = fetchMock.mock.calls.find(([url]) => url === '/api/calendar-accounts/oauth/start');
    expect(JSON.parse((sent?.[1] as RequestInit).body as string)).toEqual({
      provider: 'google',
      sync_direction: 'pull',
    });
    return tab;
  };

  it('offers the providers the server has set up', async () => {
    await open();
    expect(button('Google Calendar')).toBeTruthy();
    expect(button('Test DAV')).toBeTruthy();
  });

  it('asks a form provider for its fields, and offers only one-way sync for a read-only one', async () => {
    await open();
    await click('Test DAV');
    await click('Next');
    expect(el().querySelector('#provider-field-username')).toBeTruthy();
    expect(el().querySelector<HTMLInputElement>('#provider-field-password')?.type).toBe('password');
    expect(el().querySelectorAll('input[name="sync-direction"]').length).toBe(1);
  });

  it("shows the server's message when the sign-in is refused", async () => {
    connectAnswer = answer(400, { error: 'Wrong username or app password' });
    await open();
    await click('Test DAV');
    await click('Next');
    type('provider-field-username', 'kim');
    type('provider-field-password', 'nope');
    await click('Next');
    const sent = fetchMock.mock.calls.find(([url]) => url === '/api/calendar-accounts/connect/dav');
    expect(JSON.parse((sent?.[1] as RequestInit).body as string)).toEqual({
      fields: { username: 'kim', password: 'nope' },
      sync_direction: 'pull',
    });
    expect(el().querySelector('[role="alert"]')?.textContent).toContain('Wrong username or app password');
  });

  it('goes on to pick calendars once connected; one synced through another account is left off', async () => {
    await open();
    await click('Test DAV');
    await click('Next');
    type('provider-field-username', 'kim');
    type('provider-field-password', 'right');
    await click('Next');
    expect(el().textContent).toContain('Already synced through kim@x');
    const boxes = [...el().querySelectorAll<HTMLInputElement>('.calendar-picker__row input[type="checkbox"]')];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  it('comes back from a sign-in that failed on the sign-in step, with the reason', async () => {
    sessionStorage.setItem('hl-connect-wizard-state', JSON.stringify({ provider: 'google', syncDirection: 'two_way' }));
    await open('connect-wizard=error&message=The+sign-in+was+cancelled%2C+so+nothing+was+connected.');
    expect(el().querySelector('[role="alert"]')?.textContent).toContain('The sign-in was cancelled, so nothing');
    const twoWay = el().querySelector<HTMLInputElement>('input[name="sync-direction"]:checked');
    expect(twoWay?.closest('label')?.textContent).toContain('Two-way');
  });

  it('from another device, waits for the sign-in in the new tab to come back through the forwarding page', async () => {
    via = 'forward';
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await signInElsewhere();
    expect(el().textContent).toContain('When it says Connected, close that tab');
    vi.advanceTimersByTime(2000);
    await settle();
    expect(el().querySelector('#pasted-address')).toBeTruthy(); // still waiting
    signInState = { state: 'done', account_id: 7 };
    vi.advanceTimersByTime(2000);
    await settle();
    expect(el().textContent).toContain('Which calendars should sync?');
    expect(el().textContent).toContain('Already synced through kim@x');
  });

  it("from another device whose key lacks the forwarding page, finishes with the address that's pasted", async () => {
    via = 'paste';
    await signInElsewhere();
    expect(el().textContent).toContain("can't be reached");
    finishAnswer = answer(400, { error: "That isn't the address the sign-in ended on." });
    type('pasted-address', 'http://localhost:5000/');
    await settle();
    await click('Finish connecting');
    expect(el().querySelector('[role="alert"]')?.textContent).toContain("That isn't the address");
    finishAnswer = answer(200, { account_id: 7 });
    type('pasted-address', 'http://localhost:5000/auth/google/callback?state=s&code=c');
    await settle();
    await click('Finish connecting');
    const sent = fetchMock.mock.calls.filter(([url]) => url === '/api/calendar-accounts/oauth/finish').pop();
    expect(JSON.parse((sent?.[1] as RequestInit).body as string)).toEqual({
      address: 'http://localhost:5000/auth/google/callback?state=s&code=c',
    });
    expect(el().textContent).toContain('Which calendars should sync?');
  });

  it('shows why a sign-in from another device failed, back on the sign-in step', async () => {
    via = 'forward';
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await signInElsewhere();
    signInState = { state: 'failed', error: 'The sign-in was cancelled, so nothing was connected.' };
    vi.advanceTimersByTime(2000);
    await settle();
    expect(el().querySelector('[role="alert"]')?.textContent).toContain('The sign-in was cancelled');
    expect(el().querySelector('#pasted-address')).toBeFalsy();
  });
});

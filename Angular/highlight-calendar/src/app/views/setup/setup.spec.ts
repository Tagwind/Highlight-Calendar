import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter, Router } from '@angular/router';
import { SETUP_OPEN_KEY } from '../../services';
import { Setup } from './setup';

@Component({ template: '' })
class Stub {}

describe('Setup', () => {
  let fixture: ComponentFixture<Setup>;
  let puts: unknown[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const heading = () => el().querySelector('.hl-wizard__title')!.textContent!.trim();
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('.hl-wizard__footer button')).find(
      (b) => b.textContent!.trim() === text,
    )!;

  async function open(fragment: string | null = null) {
    // jsdom has no modal dialogs (the connect wizard opens in one)
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
    puts = [];
    sessionStorage.clear();
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(init.body as string));
        return Response.json({ complete: true });
      }
      if (url === '/api/settings/setup') {
        return Response.json({ complete: false, on_server: false, addresses: ['http://cal.local:5000'] });
      }
      if (url === '/api/calendar-accounts/providers') {
        // From a phone, Google's sign-in can't come back (calendar_accounts.py)
        return Response.json([{ key: 'google', label: 'Google Calendar', auth_type: 'oauth', connects_here: false }]);
      }
      return Response.json(url.startsWith('/api/settings/') ? {} : []);
    });
    await TestBed.configureTestingModule({
      imports: [Setup],
      providers: [
        provideRouter([{ path: '**', component: Stub }]),
        { provide: ActivatedRoute, useValue: { snapshot: { fragment, data: {} }, fragment: { pipe: () => ({}) } } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Setup);
    await settle();
  }

  afterEach(() => vi.unstubAllGlobals());

  it('walks through the steps, and finishing saves that setup is done', async () => {
    await open();
    expect(sessionStorage.getItem(SETUP_OPEN_KEY)).toBe('1');
    const headings = [heading()];
    for (let i = 0; i < 6; i++) {
      button('Next').click();
      await settle();
      headings.push(heading());
      if (heading() === 'Connect calendars') {
        // On a phone, Google is connected on the wall display: said so, without a button that can't work
        expect(el().textContent).toContain('Connect Google Calendar on the wall display');
        expect(el().textContent).not.toContain('Connect a calendar');
      }
    }
    expect(headings).toEqual([
      'Welcome to Highlight Calendar',
      'Who lives here?',
      'Connect calendars',
      'Weather',
      'AI and email (optional)',
      'Backups',
      'All set',
    ]);
    expect(el().textContent).toContain('http://cal.local:5000');

    button('Start using the calendar').click();
    await settle();
    expect(puts).toEqual([{ complete: true }]);
    expect(TestBed.inject(Router).url).toBe('/home');
    expect(sessionStorage.getItem(SETUP_OPEN_KEY)).toBeNull();
  });

  it("comes back from Google's sign-in at the Calendars step", async () => {
    await open('connect-wizard=pick-calendars&account_id=3');
    expect(heading()).toBe('Connect calendars');
  });
});

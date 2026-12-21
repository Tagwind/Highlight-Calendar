import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, Routes } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../app.routes';
import { SetupStatus } from '../models';
import { SETUP_OPEN_KEY, SetupService } from './setup.service';

@Component({ template: '' })
class Stub {}

// The app's own start-page route, with the pages it sends to stood in for
const testRoutes: Routes = [
  routes.find((r) => r.path === '' && r.pathMatch === 'full')!,
  ...['home', 'companion', 'settings', 'setup', 'welcome'].map((path) => ({ path, component: Stub })),
];

describe('SetupService and the start page', () => {
  let status: SetupStatus | null;
  let puts: unknown[];

  let harness: RouterTestingHarness | undefined;

  /** Where opening the app at `url` ends up, once the setup status is loaded as at startup. */
  async function landOn(url: string): Promise<string> {
    await TestBed.inject(SetupService).load();
    harness ??= await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return TestBed.inject(Router).url;
  }

  beforeEach(() => {
    status = { complete: false, on_server: true, addresses: ['http://cal.local:5000', 'http://192.168.1.20:5000'] };
    puts = [];
    harness = undefined;
    sessionStorage.clear();
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(init.body as string));
        return Response.json({ complete: true });
      }
      return status ? Response.json(status) : new Response('down', { status: 502 });
    });
    TestBed.configureTestingModule({ providers: [provideRouter(testRoutes)] });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('opens the welcome screen on the wall display of a new install', async () => {
    expect(await landOn('/')).toBe('/welcome');
  });

  it('opens the wizard itself on another device', async () => {
    status!.on_server = false;
    expect(await landOn('/')).toBe('/setup');
  });

  it('opens Home once setup is done, and when the server can’t say', async () => {
    status!.complete = true;
    expect(await landOn('/')).toBe('/home');
    status = null;
    TestBed.inject(SetupService).status.set(null);
    expect(await landOn('/')).toBe('/home');
  });

  it("sends Google's sign-in back to the wizard while it is open, else to Settings", async () => {
    status!.complete = true;
    expect(await landOn('/#connect-wizard=pick-calendars&account_id=3')).toBe(
      '/settings#connect-wizard=pick-calendars&account_id=3',
    );
    sessionStorage.setItem(SETUP_OPEN_KEY, '1');
    expect(await landOn('/#connect-wizard=pick-calendars&account_id=3')).toBe(
      '/setup#connect-wizard=pick-calendars&account_id=3',
    );
  });

  it('gives phones the IP address to scan and the name to bookmark, and finishing is saved', async () => {
    const setup = TestBed.inject(SetupService);
    await setup.load();
    expect(setup.ipAddress()).toBe('http://192.168.1.20:5000');
    expect(setup.nameAddress()).toBe('http://cal.local:5000');
    sessionStorage.setItem(SETUP_OPEN_KEY, '1');
    await setup.finish();
    expect(puts).toEqual([{ complete: true }]);
    expect(setup.firstRunPage()).toBeNull();
    expect(sessionStorage.getItem(SETUP_OPEN_KEY)).toBeNull();
  });
});

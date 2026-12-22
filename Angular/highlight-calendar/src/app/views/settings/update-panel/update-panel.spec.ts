import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { UpdateStatus } from '../../../models';
import { ConfirmService } from '../../../services';
import { UpdatePanel } from './update-panel';

describe('UpdatePanel', () => {
  let fixture: ComponentFixture<UpdatePanel>;
  let status: UpdateStatus;
  let calls: string[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.includes(text));

  const start = async () => {
    fixture = TestBed.createComponent(UpdatePanel);
    await settle();
  };

  beforeEach(async () => {
    // A Pi installed with git clone, running as the service, checked a while ago
    status = {
      version: '1.0.0',
      commit: '540b17c',
      build: 'aaa',
      check_problem: null,
      install_problem: null,
      checked_at: new Date().toISOString(),
      check_error: null,
      available: null,
      state: 'idle',
      error: null,
      auto_restart: true,
      auto_restart_on: true,
      auto_restart_fix: 'cd ~/highlight-calendar && ./install.sh',
      ssh_login: 'pi@highlight.local',
    };
    calls = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(`${method} ${url}`);
      if (url.endsWith('/check')) {
        status = {
          ...status,
          available: { version: '1.1.0', commit: 'bbb1111', count: 3, changes: ['Add updates', 'Fix the clock'] },
        };
      }
      if (url.endsWith('/install')) status = { ...status, state: 'installing' };
      if (url.endsWith('/auto-restart')) status = { ...status, auto_restart_on: JSON.parse(String(init!.body)).on };
      return Response.json(status);
    });
    await TestBed.configureTestingModule({
      imports: [UpdatePanel],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the version, and that it is up to date', async () => {
    await start();
    expect(el().textContent).toContain('1.0.0 (540b17c)');
    expect(el().textContent).toContain('Up to date');
    expect(el().textContent).toMatch(/Checked today at/);
    expect(button('Install update')).toBeUndefined();
  });

  it('checks, lists what is new, and installs after asking', async () => {
    await start();
    button('Check for updates')!.click();
    await settle();
    expect(el().textContent).toContain('Version 1.1.0 is available');
    expect(el().textContent).toContain('Fix the clock');
    expect(el().textContent).toContain('and 1 more');

    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    button('Install update')!.click();
    await settle();
    expect(ask).toHaveBeenCalled();
    expect(calls).toContain('POST /api/system/update/install');
    expect(el().textContent).toContain('Installing the update');
    expect(button('Check for updates')).toBeUndefined();
  });

  it("says why an update can't be installed here, and doesn't offer it", async () => {
    status.available = { version: '1.1.0', commit: 'bbb1111', count: 1, changes: ['Add updates'] };
    status.install_problem = 'Files of this copy were changed by hand';
    await start();
    expect(el().textContent).toContain('changed by hand');
    expect(button('Install update')!.disabled).toBe(true);
  });

  it("says why a copy that wasn't cloned can't check", async () => {
    status.commit = null;
    status.check_problem = "This copy wasn't installed with git clone";
    status.install_problem = status.check_problem;
    await start();
    expect(el().textContent).toContain('1.0.0');
    expect(el().textContent).toContain('git clone');
    expect(button('Check for updates')).toBeUndefined();
  });

  it('shows why the last install failed', async () => {
    status.state = 'failed';
    status.error = 'Installing the new version failed, so the calendar stays on the version it was on.';
    await start();
    expect(el().querySelector('[role="alert"]')!.textContent).toContain('stays on the version');
  });

  it('says the Pi restarts by itself after an update that needs it', async () => {
    await start();
    expect(el().textContent).toContain('it restarts by itself');
    expect(el().querySelector('hl-copy-field')).toBeNull();
  });

  it("gives the command to run when the Pi can't restart itself yet", async () => {
    status = { ...status, auto_restart: false };
    await start();
    expect(el().textContent).toContain('ssh pi@highlight.local');
    expect((el().querySelector('hl-copy-field input') as HTMLInputElement).value).toBe(
      'cd ~/highlight-calendar && ./install.sh',
    );
  });

  it("says nothing about restarting where the calendar doesn't install its own updates", async () => {
    status = { ...status, auto_restart: null };
    await start();
    expect(el().textContent).not.toContain('Restarting after an update');
  });

  it('turns restarting by itself off with the switch, and says a notification will ask instead', async () => {
    await start();
    const toggle = el().querySelector('hl-toggle input, hl-toggle button') as HTMLElement;
    toggle.click();
    await settle();
    expect(calls).toContain('PUT /api/system/update/auto-restart');
    expect(el().textContent).toContain('Switched off');
  });
});

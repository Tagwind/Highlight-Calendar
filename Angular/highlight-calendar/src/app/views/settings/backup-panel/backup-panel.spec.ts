import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BackupStatus } from '../../../models';
import { ConfirmService, SetupService } from '../../../services';
import { BackupPanel } from './backup-panel';

describe('BackupPanel', () => {
  let fixture: ComponentFixture<BackupPanel>;
  let status: BackupStatus;
  let calls: { method: string; body: unknown }[];
  let runFails: string | null;

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const folderBox = () => el().querySelector<HTMLInputElement>('#backup-folder')!;
  const backUpNow = () =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.includes('Back up now'))!;

  beforeEach(async () => {
    // A new install: the default folder, nothing backed up yet
    status = {
      folder: '',
      default_folder: '/home/pi/highlight/backups',
      folder_in_use: '/home/pi/highlight/backups',
      on_this_machine: true,
      keep: 14,
      hour: 3,
      last_at: null,
      last_error: null,
      backups: [],
      network: { share: null, error: null },
    };
    calls = [];
    runFails = null;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : null;
      calls.push({ method, body });
      if (url.endsWith('/network')) {
        if (method === 'POST' && body.password === 'wrong') {
          return Response.json({ error: 'The NAS refused that username and password.' }, { status: 400 });
        }
        const connected = method === 'POST';
        status = {
          ...status,
          folder: connected ? 'smb://192.168.1.5/backups' : '',
          on_this_machine: !connected,
          network: { share: connected ? body.share : null, error: null },
        };
        return Response.json(status);
      }
      if (method === 'PATCH') {
        if (body.folder === '/mnt/missing') {
          return Response.json({ error: "There's no folder /mnt/missing on the calendar's server" }, { status: 400 });
        }
        status = { ...status, folder: body.folder, folder_in_use: body.folder, on_this_machine: !body.folder };
      }
      if (method === 'POST') {
        if (runFails) return Response.json({ error: runFails }, { status: 400 });
        const at = new Date().toISOString();
        status = { ...status, last_at: at, backups: [{ name: 'calendar-x.db', size: 1000, at }] };
      }
      return Response.json(status);
    });
    await TestBed.configureTestingModule({ imports: [BackupPanel] }).compileComponents();
    fixture = TestBed.createComponent(BackupPanel);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('warns while the backups are next to the calendar, and says none has been made', () => {
    expect(folderBox().value).toBe('');
    expect(folderBox().placeholder).toBe('/home/pi/highlight/backups');
    expect(el().textContent).toContain('on the same disk as the calendar');
    expect(el().querySelector('#backup-last')!.textContent).toContain('No backup has been made yet');
    expect(el().textContent).toContain('keeps the newest 14');
  });

  it('saves a folder typed just before "Back up now", then backs up', async () => {
    folderBox().value = '/mnt/backups';
    folderBox().dispatchEvent(new Event('input'));
    backUpNow().click();
    await settle();
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([
      { method: 'PATCH', body: { folder: '/mnt/backups' } },
      { method: 'POST', body: null },
    ]);
    expect(el().textContent).not.toContain('on the same disk');
    expect(el().querySelector('#backup-last')!.textContent).toMatch(/Last backup today at .* · 1 kept/);
  });

  it("shows why a folder isn't taken, and doesn't back up into it", async () => {
    folderBox().value = '/mnt/missing';
    folderBox().dispatchEvent(new Event('input'));
    backUpNow().click();
    await settle();
    expect(el().querySelector('#backup-folder-status')!.textContent).toContain("There's no folder /mnt/missing");
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('shows why a backup failed', async () => {
    runFails = "Couldn't write to the backup folder";
    backUpNow().click();
    await settle();
    expect(el().querySelector('[role="alert"]')!.textContent).toContain("Couldn't write to the backup folder");
  });

  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.trim().startsWith(text));
  const type = (id: string, value: string) => {
    const box = el().querySelector<HTMLInputElement>(`#${id}`)!;
    box.value = value;
    box.dispatchEvent(new Event('input'));
  };

  // What's typed in the form's share box
  const SHARE = String.raw`\\192.168.1.5\backups`;

  it('connects a network folder, then backs up there', async () => {
    button('Connect a network folder')!.click();
    await settle();
    type('share-address', SHARE);
    type('share-user', 'anna');
    type('share-password', 'wrong');
    fixture.detectChanges();
    button('Connect')!.click();
    await settle();
    expect(el().querySelector('[role="alert"]')!.textContent).toContain('refused that username');

    type('share-password', 'secret');
    fixture.detectChanges();
    button('Connect')!.click();
    await settle();
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      { share: SHARE, username: 'anna', password: 'wrong' },
      { share: SHARE, username: 'anna', password: 'secret' },
      null, // and backs up straight away
    ]);
    expect(el().textContent).toContain(`Connected to ${SHARE}`);
    expect(el().querySelector('#share-password')).toBeNull();
    expect(el().textContent).not.toContain('on the same disk');
  });

  it("says when the connected network folder can't be reached, and hides the folder box", async () => {
    status.folder = 'smb://192.168.1.5/backups';
    status.on_this_machine = false;
    status.network = { share: SHARE, error: "Couldn't reach 192.168.1.5." };
    fixture = TestBed.createComponent(BackupPanel);
    await settle();
    expect(el().textContent).toContain(`Can't reach ${SHARE} right now`);
    expect(el().querySelector('#backup-folder')).toBeNull();
    expect(button('Disconnect')).toBeDefined();
  });
});

describe('BackupPanel restoring', () => {
  let fixture: ComponentFixture<BackupPanel>;
  let calls: { url: string; body: unknown }[];
  let answer: Response | null;
  let confirmed: boolean;
  let reloads: number;
  const wall = signal<{ wall_display: boolean } | null>({ wall_display: false });
  const backups = Array.from({ length: 7 }, (_, i) => ({
    name: `calendar-2026122${i}-030000.db`,
    size: 1_500_000,
    at: `2026-12-2${i}T09:00:00Z`,
  })).reverse();

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).filter((b) => b.textContent!.trim() === text);

  beforeEach(async () => {
    calls = [];
    answer = null;
    confirmed = true;
    reloads = 0;
    wall.set({ wall_display: false });
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.includes('/restore')) {
        calls.push({ url, body: init?.body });
        return answer ?? Response.json({ restored_at: '', kept: '/x.bak', sign_ins_readable: true, restarting: false });
      }
      return Response.json({
        folder: 'smb://nas/backups',
        default_folder: '/d',
        folder_in_use: 'smb://nas/backups',
        on_this_machine: false,
        keep: 14,
        hour: 3,
        last_at: backups[0].at,
        last_error: null,
        backups,
        network: { share: '\\nas\backups', error: null },
      });
    });
    await TestBed.configureTestingModule({
      imports: [BackupPanel],
      providers: [
        { provide: ConfirmService, useValue: { ask: async () => confirmed } },
        { provide: SetupService, useValue: { status: wall } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(BackupPanel);
    vi.spyOn(fixture.componentInstance as unknown as { reload(): void }, 'reload').mockImplementation(() => reloads++);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('lists the newest backups, then all of them', async () => {
    expect(button('Restore')).toHaveLength(5);
    expect(el().textContent).toContain('1.4 MB');
    button('Show all 7 backups')[0].click();
    await settle();
    expect(button('Restore')).toHaveLength(7);
  });

  it('restores one once confirmed, then reloads the calendar', async () => {
    confirmed = false;
    button('Restore')[0].click();
    await settle();
    expect(calls).toEqual([]);

    confirmed = true;
    button('Restore')[0].click();
    await settle();
    expect(calls).toEqual([{ url: '/api/settings/backup/restore', body: JSON.stringify({ name: backups[0].name }) }]);
    expect(reloads).toBe(1);
  });

  it("says when sign-ins can't be used here, and waits to reload until that is read", async () => {
    answer = Response.json({ restored_at: '', kept: '/x.bak', sign_ins_readable: false, restarting: false });
    button('Restore')[1].click();
    await settle();
    expect(el().textContent).toContain('connect those accounts again');
    expect(reloads).toBe(0);
    button('Reload the calendar')[0].click();
    expect(reloads).toBe(1);
  });

  it('uploads a backup file, and shows why one is refused', async () => {
    answer = Response.json({ error: "That file isn't a calendar backup." }, { status: 400 });
    const file = new File(['x'], 'calendar-20261222-030000.db');
    const input = { files: [file], value: 'calendar-20261222-030000.db' };
    await (fixture.componentInstance as unknown as { restoreFile(i: unknown): Promise<void> }).restoreFile(input);
    await settle();
    expect(calls).toEqual([{ url: '/api/settings/backup/restore-upload', body: file }]);
    expect(el().textContent).toContain("That file isn't a calendar backup.");
    expect(reloads).toBe(0);
  });

  it('offers no file upload on the wall display', async () => {
    expect(button('Restore from a file…')).toHaveLength(1);
    wall.set({ wall_display: true });
    await settle();
    expect(button('Restore from a file…')).toHaveLength(0);
    expect(button('Restore')).toHaveLength(5);
  });
});

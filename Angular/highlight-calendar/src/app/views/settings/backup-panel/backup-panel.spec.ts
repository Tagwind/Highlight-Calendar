import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BackupStatus } from '../../../models';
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

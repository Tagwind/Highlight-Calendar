import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ActivatedRoute, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { SmartHomeSettings, WordGameSettings } from '../../models';
import { ConfirmService, SmartHomeService } from '../../services';
import { Settings } from './settings';

describe('Settings', () => {
  let component: Settings;
  let fixture: ComponentFixture<Settings>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Settings],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(Settings);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

describe('Settings › Daily Word', () => {
  let fixture: ComponentFixture<Settings>;
  let saved: WordGameSettings;
  let patches: unknown[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const toggle = (label: string) =>
    el().querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${label}"]`)!;
  const dropDown = (label: string) => el().querySelector<HTMLElement>(`[role="combobox"][aria-label="${label}"]`)!;
  /** Opens the drop-down and picks the option with this text. */
  const choose = async (label: string, option: string) => {
    const trigger = dropDown(label);
    trigger.click();
    await settle();
    // Only this drop-down's own list: another's may still be on the page
    const list = el().querySelector(`#${trigger.getAttribute('aria-controls')}`)!;
    Array.from(list.querySelectorAll<HTMLElement>('[role="option"]'))
      .find((o) => o.textContent!.trim() === option)!
      .click();
    await settle();
  };

  beforeEach(async () => {
    // A new install: off, and off for everyone
    saved = {
      enabled: false,
      stars_quick: 3,
      stars_pass: 1,
      win_within: 3,
      profiles: [
        { profile_id: 1, enabled: false, difficulty: 'hard' },
        { profile_id: 2, enabled: false, difficulty: 'hard' },
      ],
    };
    patches = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/profiles')) {
        return Response.json([
          { id: 1, name: 'Emma', icon: null, color: '#3366ff' },
          { id: 2, name: 'Jack', icon: null, color: '#ff6633' },
        ]);
      }
      if (url.startsWith('/api/settings/word-game')) {
        if (init?.method === 'PATCH') {
          const change = JSON.parse(init.body as string);
          patches.push(change);
          saved = {
            ...saved,
            ...change,
            enabled: change.enabled ?? saved.enabled,
            profiles: saved.profiles.map((p) => ({
              ...p,
              ...change.profiles?.find((c: { profile_id: number }) => c.profile_id === p.profile_id),
            })),
          };
        }
        return Response.json(saved);
      }
      return Response.json(url.startsWith('/api/settings/') ? {} : []);
    });
    await TestBed.configureTestingModule({ imports: [Settings], providers: [provideRouter([])] }).compileComponents();
    fixture = TestBed.createComponent(Settings);
    await settle();
    Array.from(el().querySelectorAll<HTMLButtonElement>('.nav__item'))
      .find((b) => b.textContent!.includes('Daily Word'))!
      .click();
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('starts off: every player switched off, hard, and greyed out until the game is on; 3 and 1 stars', () => {
    expect(toggle('Turn on the Daily Word').getAttribute('aria-checked')).toBe('false');
    expect(toggle('Emma plays the Daily Word').getAttribute('aria-checked')).toBe('false');
    expect(toggle('Emma plays the Daily Word').disabled).toBe(true);
    expect(dropDown('Jack’s difficulty').textContent).toContain('Hard (5 letters)');
    expect(dropDown('Stars for solving it in 3 tries or fewer').textContent).toContain('3 ⭐');
    expect(dropDown('Stars for solving it in more than 3 tries').textContent).toContain('1 ⭐');
  });

  it('turns the game on, then a player, and sets their difficulty', async () => {
    toggle('Turn on the Daily Word').click();
    await settle();
    expect(patches).toEqual([{ enabled: true }]);
    expect(toggle('Emma plays the Daily Word').disabled).toBe(false);

    toggle('Emma plays the Daily Word').click();
    await settle();
    await choose('Emma’s difficulty', 'Easy (3 letters)');
    expect(patches.slice(1)).toEqual([
      { profiles: [{ profile_id: 1, enabled: true }] },
      { profiles: [{ profile_id: 1, difficulty: 'easy' }] },
    ]);
    expect(dropDown('Emma’s difficulty').textContent).toContain('Easy (3 letters)');
    expect(toggle('Jack plays the Daily Word').getAttribute('aria-checked')).toBe('false');
  });

  it('sets the stars for a quick win and for a slower one', async () => {
    toggle('Turn on the Daily Word').click();
    await settle();
    await choose('Stars for solving it in 3 tries or fewer', '5 ⭐');
    await choose('Stars for solving it in more than 3 tries', 'None');
    expect(patches.slice(1)).toEqual([{ stars_quick: 5 }, { stars_pass: 0 }]);
    expect(dropDown('Stars for solving it in more than 3 tries').textContent).toContain('None');
  });
});

describe('Settings › Smart Home', () => {
  let fixture: ComponentFixture<Settings>;
  let saved: SmartHomeSettings;
  let requests: { method: string; body?: unknown }[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const toggle = () => el().querySelector<HTMLButtonElement>('button[role="switch"][aria-label="Turn on Smart Home"]')!;
  const button = (label: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('hl-button button')).find((b) =>
      b.textContent!.includes(label),
    );
  const address = () => el().querySelector<HTMLInputElement>('#home-assistant-url');

  async function open(settings: Partial<SmartHomeSettings>, fragment: string | null = null) {
    saved = { enabled: false, url: '', connected: false, user: '', home: '', ...settings };
    requests = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/settings/smart-home')) {
        if (init?.method === 'PATCH') {
          const change = JSON.parse(init.body as string);
          requests.push({ method: 'PATCH', body: change });
          saved = { ...saved, ...change };
        }
        return Response.json(saved);
      }
      if (url === '/api/smart-home/connection' && init?.method === 'DELETE') {
        requests.push({ method: 'DELETE' });
        saved = { ...saved, connected: false, user: '', home: '' };
        return Response.json({ ...saved, token_deleted: true });
      }
      return Response.json(url.startsWith('/api/settings/') ? {} : []);
    });
    await TestBed.configureTestingModule({
      imports: [Settings],
      providers: [
        provideRouter([]),
        { provide: ActivatedRoute, useValue: { snapshot: { fragment }, fragment: of(fragment) } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Settings);
    await settle();
    if (!fragment) {
      Array.from(el().querySelectorAll<HTMLButtonElement>('.nav__item'))
        .find((b) => b.textContent!.includes('Smart Home'))!
        .click();
      await settle();
    }
  }

  afterEach(() => vi.unstubAllGlobals());

  it('starts off, with nothing to connect, and turns on and off again', async () => {
    await open({});
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(address()).toBeNull();

    toggle().click();
    await settle();
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(address()).not.toBeNull();

    toggle().click();
    await settle();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
    expect(requests).toEqual([
      { method: 'PATCH', body: { enabled: true } },
      { method: 'PATCH', body: { enabled: false } },
    ]);
  });

  it('suggests where a new Home Assistant answers, and signs in at the address typed', async () => {
    await open({ enabled: true });
    const signIn = vi.spyOn(TestBed.inject(SmartHomeService), 'signIn').mockImplementation(() => undefined);
    expect(address()!.value).toBe('http://homeassistant.local:8123');

    address()!.value = '192.168.1.20:8123';
    address()!.dispatchEvent(new Event('input'));
    await settle();
    button('Sign in with Home Assistant')!.click();
    expect(signIn).toHaveBeenCalledWith('192.168.1.20:8123');
  });

  it('shows the connection, and disconnects after asking', async () => {
    await open({ enabled: true, url: 'http://ha.test:8123', connected: true, user: 'Taylor', home: 'Our House' });
    expect(el().textContent).toContain('Connected to Our House');
    expect(el().textContent).toContain('signed in as Taylor');
    expect(address()).toBeNull();

    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    button('Disconnect')!.click();
    await settle();
    expect(requests).toEqual([{ method: 'DELETE' }]);
    expect(el().textContent).not.toContain('Connected to');
    expect(address()!.value).toBe('http://ha.test:8123');
  });

  it('keeps updates, backups and setup in System, and opens there from the update notification', async () => {
    await open({}, 'updates');
    expect(el().querySelector('.section__title')!.textContent).toBe('System');
    expect(el().querySelector('hl-update-panel')).toBeTruthy();
    expect(el().querySelector('hl-backup-panel')).toBeTruthy();
    expect(el().textContent).toContain('Run setup again');
  });

  it('opens on Smart Home with the reason when a sign-in comes back without connecting', async () => {
    const message = "Couldn't reach Home Assistant at http://ha.test:8123.";
    await open({ enabled: true }, new URLSearchParams({ 'smart-home': 'error', message }).toString());
    expect(el().querySelector('.section__title')!.textContent).toBe('Smart Home');
    expect(el().querySelector('[role="alert"]')!.textContent).toContain(message);
  });
});

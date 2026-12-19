import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { WordGameSettings } from '../../models';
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

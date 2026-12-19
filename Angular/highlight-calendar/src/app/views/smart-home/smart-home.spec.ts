import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { HouseMap, SmartHomeSettings, SmartHomeState } from '../../models';
import { SmartHome } from './smart-home';

const MAP: HouseMap = {
  width: 6,
  height: 4,
  tiles: ['      ', ' 11 22', ' 11#22', '      '],
  rooms: [
    { id: '1', segment: 1, name: 'Laundry Room', area_id: 'laundry' },
    { id: '2', segment: 2, name: 'Master bedroom', area_id: null },
  ],
  dock: [1, 1],
  vacuum: 'vacuum.rocky',
  floor: 'Main Floor',
};

const STATE: SmartHomeState = {
  areas: [
    { id: 'bedroom', name: 'Bedroom' },
    { id: 'laundry', name: 'Laundry Room' },
    { id: 'basement', name: 'Basement' },
  ],
  people: [{ entity_id: 'person.taylor', name: 'Taylor', state: 'home' }],
  vacuums: [{ entity_id: 'vacuum.rocky', name: 'Rocky', domain: 'vacuum', state: 'docked', area_id: 'laundry' }],
  things: [
    { entity_id: 'light.laundry', name: 'Laundry light', domain: 'light', state: 'off', area_id: 'laundry' },
    {
      entity_id: 'media_player.xbox',
      name: 'Xbox',
      domain: 'media_player',
      state: 'playing',
      area_id: 'basement',
      detail: 'Game',
    },
    { entity_id: 'media_player.display', name: 'Display', domain: 'media_player', state: 'off', area_id: null },
  ],
  actions: [{ entity_id: 'script.good_night', name: 'Good night', domain: 'script' }],
};

describe('SmartHome', () => {
  let fixture: ComponentFixture<SmartHome>;
  let posts: { url: string; body: unknown }[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.trim() === text);
  const window = (label: string) => el().querySelector<HTMLElement>(`section[aria-label="${label}"]`);

  async function open(settings: Partial<SmartHomeSettings>, map: HouseMap | null) {
    posts = [];
    let saved = map;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' || init?.method === 'PATCH') {
        posts.push({ url, body: init.body ? JSON.parse(init.body as string) : null });
        if (url === '/api/smart-home/map/build') saved = MAP;
        if (url.startsWith('/api/smart-home/map/rooms/')) {
          const area = JSON.parse(init.body as string).area_id;
          saved = { ...saved!, rooms: saved!.rooms.map((r) => (url.endsWith(r.id) ? { ...r, area_id: area } : r)) };
        }
        return Response.json(url.startsWith('/api/smart-home/map') ? { map: saved } : { ok: true });
      }
      if (url === '/api/settings/smart-home') {
        return Response.json({
          enabled: true,
          url: 'http://ha.test',
          connected: true,
          user: '',
          home: '',
          ...settings,
        });
      }
      if (url === '/api/smart-home/map') return Response.json({ map: saved });
      if (url === '/api/smart-home/home') return Response.json(STATE);
      return Response.json({});
    });
    await TestBed.configureTestingModule({ imports: [SmartHome], providers: [provideRouter([])] }).compileComponents();
    fixture = TestBed.createComponent(SmartHome);
    await settle();
  }

  afterEach(() => vi.unstubAllGlobals());

  it('asks to sign in when Home Assistant isn’t connected', async () => {
    await open({ connected: false }, null);
    expect(el().textContent).toContain('Not connected');
    expect(el().querySelector('a[href="/settings#smart-home"]')).not.toBeNull();
  });

  it('draws the map from the vacuum when there isn’t one yet', async () => {
    await open({}, null);
    expect(el().querySelector('hl-house-map')).toBeNull();
    button('Draw the map')!.click();
    await settle();
    expect(posts.map((p) => p.url)).toEqual(['/api/smart-home/map/build']);
    expect(el().querySelector('hl-house-map')).not.toBeNull();
  });

  it('shows a room’s devices and turns one on', async () => {
    await open({}, MAP);
    expect(el().textContent).toContain('Tap a room');
    button('Laundry Room')!.click();
    await settle();
    expect(window('Room')!.textContent).toContain('Laundry light');
    el().querySelector<HTMLButtonElement>('[aria-label="Turn Laundry light on"]')!.click();
    await settle();
    expect(posts).toEqual([{ url: '/api/smart-home/action', body: { action: 'toggle', entity_id: 'light.laundry' } }]);
    expect(el().querySelector('[aria-label="Turn Laundry light off"]')).not.toBeNull();
  });

  it('sends the vacuum to clean the chosen room', async () => {
    await open({}, MAP);
    button('Master bedroom')!.click();
    await settle();
    expect(window('Room')!.textContent).toContain('Link it to a Home Assistant room');
    button('Send Rocky to clean here')!.click();
    await settle();
    expect(posts[0]).toEqual({
      url: '/api/smart-home/action',
      body: { action: 'vacuum_clean_room', entity_id: 'vacuum.rocky', segment: 2 },
    });
  });

  it('runs the vacuum, the actions, and shows who’s home', async () => {
    await open({}, MAP);
    expect(window('Vacuum')!.textContent).toContain('Docked');
    button('Clean the house')!.click();
    button('Good night')!.click();
    await settle();
    expect(posts.map((p) => p.body)).toEqual([
      { action: 'vacuum_start', entity_id: 'vacuum.rocky' },
      { action: 'run', entity_id: 'script.good_night' },
    ]);
    expect(window('People')!.textContent).toContain('Taylor');
    expect(window('People')!.textContent).toContain('Home');
  });

  it('lists devices that aren’t in a room on the map by their area, the ones in no area last', async () => {
    await open({}, MAP);
    const titles = Array.from(el().querySelectorAll('.window__title')).map((t) => t.textContent!.trim());
    expect(titles.slice(-2)).toEqual(['Basement', 'No room']);
    expect(window('Basement')!.textContent).toContain('♪ Game');
    button('Pause')!.click();
    await settle();
    expect(posts[0].body).toEqual({ action: 'play_pause', entity_id: 'media_player.xbox' });
  });
});

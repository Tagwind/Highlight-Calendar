import { ComponentFixture, TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { EventFormDialog } from './event-form-dialog';

const PROFILES = [
  { id: 1, name: 'Sam', icon: null, color: '#ff0000', birth_date: null, calendar_ids: [7, 8] },
  { id: 2, name: 'Alex', icon: null, color: '#00ff00', birth_date: null, calendar_ids: [] },
];
const ACCOUNTS = [
  {
    id: 1,
    provider: 'google',
    email: 'sam@example.com',
    sync_direction: 'two_way',
    can_write: true,
    calendars: [
      { id: 7, calendar_id: 'a', summary: 'Family', sync_enabled: 1, access_role: 'owner' },
      { id: 8, calendar_id: 'b', summary: 'Holidays', sync_enabled: 1, access_role: 'reader' },
    ],
  },
];

describe('EventFormDialog', () => {
  let fixture: ComponentFixture<EventFormDialog>;
  let posts: Record<string, unknown>[];
  let failIds: number[];

  const el = () => fixture.nativeElement as HTMLElement;
  const query = <T extends Element>(selector: string) => el().querySelector<T>(selector)!;

  async function openDialog() {
    fixture.componentRef.setInput('date', new Date(2026, 11, 12));
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
  }

  function typeTitle(title: string) {
    const input = query<HTMLInputElement>('#event-title');
    input.value = title;
    input.dispatchEvent(new Event('input'));
  }

  async function submit() {
    query<HTMLFormElement>('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
    posts = [];
    failIds = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const json = (body: unknown, ok = true, status = 200) => ({ ok, status, json: async () => body });
        if (url === '/api/profiles') return json(PROFILES);
        if (url === '/api/calendar-accounts') return json(ACCOUNTS);
        if (url !== '/api/events') return { ok: true, status: 200, text: async () => '', json: async () => ({}) }; // icons
        const body = JSON.parse(String(init?.body));
        posts.push(body);
        if (failIds.includes(body.synced_calendar_id)) return json({ error: 'Nope' }, false, 403);
        return json({ id: posts.length, sync: body.synced_calendar_id ? { status: 'synced' } : undefined }, true, 201);
      }),
    );
    await TestBed.configureTestingModule({ imports: [EventFormDialog] }).compileComponents();
    fixture = TestBed.createComponent(EventFormDialog);
    await fixture.whenStable();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('should create', () => {
    expect(fixture.componentInstance).toBeTruthy();
  });

  it('shows no calendars until a profile is chosen, then lists that profile’s calendars', async () => {
    await openDialog();
    expect(el().querySelectorAll('hl-checkbox').length).toBe(0);

    query<HTMLButtonElement>('hl-avatar button').click();
    await fixture.whenStable();

    const boxes = el().querySelectorAll<HTMLInputElement>('hl-checkbox input');
    expect(boxes.length).toBe(2);
    expect(boxes[0].disabled).toBe(false); // Family: owner
    expect(boxes[1].disabled).toBe(true); // Holidays: reader
  });

  it('adds an all-day event to each ticked calendar, with an exclusive end day', async () => {
    await openDialog();
    typeTitle('Birthday');
    query<HTMLButtonElement>('hl-toggle button').click(); // All day
    query<HTMLButtonElement>('hl-avatar button').click();
    await fixture.whenStable();
    const family = query<HTMLInputElement>('hl-checkbox input');
    family.checked = true;
    family.dispatchEvent(new Event('change'));
    await submit();

    await vi.waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]).toMatchObject({
      title: 'Birthday',
      all_day: true,
      start: '2026-12-12',
      end: '2026-12-13',
      synced_calendar_id: 7,
    });
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('saves a local event in the profile color when no calendar is ticked', async () => {
    await openDialog();
    typeTitle('Dentist');
    query<HTMLButtonElement>('hl-avatar button').click();
    await fixture.whenStable();
    await submit();

    await vi.waitFor(() => expect(posts.length).toBe(1));
    expect(posts[0]['synced_calendar_id']).toBeUndefined();
    expect(posts[0]['color']).toBe('#ff0000');
    expect(posts[0]['all_day']).toBe(false);
  });

  it('keeps the end the same distance after the start when the start time moves', async () => {
    await openDialog();
    const [start, end] = Array.from(el().querySelectorAll<HTMLInputElement>('hl-time-picker input'));
    const before = start.value;
    expect(before).not.toBe('');

    start.value = '14:00';
    start.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(end.value).toBe('15:00'); // the default event is one hour long
  });

  it('asks for a title and does not save without one', async () => {
    await openDialog();
    await submit();

    expect(posts.length).toBe(0);
    expect(el().textContent).toContain('Enter a title');
  });

  it('stays open after a failure and only retries the calendar that failed', async () => {
    failIds = [7];
    await openDialog();
    typeTitle('Trip');
    query<HTMLButtonElement>('hl-avatar button').click();
    await fixture.whenStable();
    const family = query<HTMLInputElement>('hl-checkbox input');
    family.checked = true;
    family.dispatchEvent(new Event('change'));
    await submit();

    await vi.waitFor(() => expect(el().querySelector('.problems')).not.toBeNull());
    expect(el().querySelector('.problems')!.textContent).toContain('Family: Nope');
    expect(fixture.componentInstance.open()).toBe(true);
    expect(query<HTMLButtonElement>('.save').textContent).toContain('Retry');
  });
});

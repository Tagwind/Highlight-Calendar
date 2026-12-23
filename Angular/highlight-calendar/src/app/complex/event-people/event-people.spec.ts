import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarEvent } from '../../models/calendar-event';
import { Profile } from '../../models/profile';
import { EventPeople } from './event-people';

const profile = (id: number, name: string, color: string): Profile => ({
  id,
  name,
  icon: null,
  color,
  birth_date: null,
  calendar_ids: [],
  is_multiple: false,
  shared_calendar_ids: [],
  primary_calendar_ids: [],
});
const PROFILES = [
  profile(1, 'Ann', '#e53935'),
  profile(2, 'Ben', '#1e88e5'),
  profile(3, 'Cal', '#43a047'),
  profile(4, 'Dee', '#8e24aa'),
];

describe('EventPeople', () => {
  let fixture: ComponentFixture<EventPeople>;
  const el = () => fixture.nativeElement as HTMLElement;
  const show = async (ev: Partial<CalendarEvent>) => {
    fixture.componentRef.setInput('event', { title: 'Swim', start: '', end: '', ...ev });
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };

  beforeEach(async () => {
    vi.stubGlobal('fetch', async () => Response.json(PROFILES));
    await TestBed.configureTestingModule({ imports: [EventPeople] }).compileComponents();
    fixture = TestBed.createComponent(EventPeople);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the people an event was made for, up to three, then +N', async () => {
    await show({ profile_ids: [1, 2, 3, 4] });
    const faces = [...el().querySelectorAll<HTMLElement>('.face')];
    expect(faces.map((f) => f.textContent?.trim())).toEqual(['A', 'B', 'C']);
    expect(faces[0].style.background).toBe('rgb(229, 57, 53)');
    expect(el().querySelector('.more')?.textContent).toBe('+1');
    expect(el().querySelector('.names')?.textContent).toBe('For Ann, Ben, Cal, Dee:');
  });

  it("shows the profile an event's calendar is linked to, and nothing for nobody", async () => {
    await show({ profile_id: 2 });
    expect([...el().querySelectorAll('.face')].map((f) => f.textContent?.trim())).toEqual(['B']);
    await show({ profile_id: null, profile_ids: [] });
    expect(el().querySelector('.face')).toBeNull();
  });
});

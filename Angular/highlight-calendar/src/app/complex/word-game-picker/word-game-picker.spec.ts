import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Profile } from '../../models';
import { WordGamePicker } from './word-game-picker';

const profile = (id: number, name: string): Profile => ({
  id,
  name,
  icon: null,
  color: '#3366ff',
  birth_date: null,
  calendar_ids: [],
  is_multiple: false,
  shared_calendar_ids: [],
  primary_calendar_ids: [],
});

describe('WordGamePicker', () => {
  let fixture: ComponentFixture<WordGamePicker>;
  const el = () => fixture.nativeElement as HTMLElement;
  const button = (name: string) => el().querySelector<HTMLButtonElement>(`button[aria-label^="${name}"]`);

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WordGamePicker] }).compileComponents();
    fixture = TestBed.createComponent(WordGamePicker);
    fixture.componentRef.setInput('players', [
      { profile: profile(1, 'Emma'), status: null },
      { profile: profile(2, 'Jack'), status: 'playing' },
      { profile: profile(3, 'Mia'), status: 'won' },
    ]);
    await fixture.whenStable();
  });

  it('shows each player and what picking them does', () => {
    expect(button('Emma')!.getAttribute('aria-label')).toBe('Emma: Play');
    expect(button('Jack')!.getAttribute('aria-label')).toBe('Jack: Keep going');
    expect(button('Mia')!.getAttribute('aria-label')).toBe('Mia: Solved! See stats');
  });

  it('tells which player was picked', () => {
    const picked: number[] = [];
    fixture.componentInstance.pick.subscribe((id) => picked.push(id));
    button('Jack')!.click();
    expect(picked).toEqual([2]);
  });

  it("can't be picked from while a player is opening", async () => {
    fixture.componentRef.setInput('busyId', 1);
    await fixture.whenStable();
    expect(button('Jack')).toBeNull();
  });
});

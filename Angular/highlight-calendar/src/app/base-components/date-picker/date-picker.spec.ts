import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DatePicker, parseTimeText } from './date-picker';

describe('parseTimeText', () => {
  it('reads the ways people type a time', () => {
    expect(parseTimeText('11pm')).toEqual({ h: 23, m: 0 });
    expect(parseTimeText('11:30 PM')).toEqual({ h: 23, m: 30 });
    expect(parseTimeText('11 p.m.')).toEqual({ h: 23, m: 0 });
    expect(parseTimeText('11.30p')).toEqual({ h: 23, m: 30 });
    expect(parseTimeText('12am')).toEqual({ h: 0, m: 0 });
    expect(parseTimeText('12:15 pm')).toEqual({ h: 12, m: 15 });
    expect(parseTimeText('6:05 AM')).toEqual({ h: 6, m: 5 });
    expect(parseTimeText('23:30')).toEqual({ h: 23, m: 30 });
    expect(parseTimeText('2330')).toEqual({ h: 23, m: 30 });
    expect(parseTimeText('730')).toEqual({ h: 7, m: 30 });
    expect(parseTimeText('7')).toEqual({ h: 7, m: 0 });
  });

  it("refuses what isn't a time", () => {
    for (const text of ['25:00', '10:60', '13pm', '0am', 'soon', '', '1:2', '11:30:15']) {
      expect(parseTimeText(text)).toBeNull();
    }
  });
});

describe('DatePicker', () => {
  let component: DatePicker;
  let fixture: ComponentFixture<DatePicker>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DatePicker],
    }).compileComponents();

    fixture = TestBed.createComponent(DatePicker);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('takes a typed time in a time picker, and only there', async () => {
    const field = () => fixture.nativeElement.querySelector('input') as HTMLInputElement;
    const type = async (text: string, end: 'Enter' | 'blur') => {
      field().value = text;
      field().dispatchEvent(new Event('input'));
      if (end === 'Enter') field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
      else field().dispatchEvent(new Event('blur'));
      fixture.detectChanges();
      await fixture.whenStable();
    };
    const shown = () => component.value() as Date | null;

    expect(field().readOnly).toBe(true); // a date picker: picked only
    fixture.componentRef.setInput('view', 'time');
    fixture.detectChanges();
    expect(field().readOnly).toBe(false);

    await type('11:30 pm', 'Enter');
    expect([shown()?.getHours(), shown()?.getMinutes()]).toEqual([23, 30]);
    await type('6am', 'blur');
    expect([shown()?.getHours(), shown()?.getMinutes()]).toEqual([6, 0]);

    await type('nonsense', 'blur'); // not a time: it keeps the one it had
    expect([shown()?.getHours(), shown()?.getMinutes()]).toEqual([6, 0]);
    expect(field().value).not.toBe('nonsense');

    await type('', 'Enter'); // emptied: cleared
    expect(shown()).toBeNull();
  });

  it('steps minutes onto the step grid, from a time that is off it', async () => {
    fixture.componentRef.setInput('view', 'time');
    fixture.componentRef.setInput('stepMinute', 5);
    component.value.set(new Date(2000, 0, 1, 10, 43));
    // What opening the picker does: the spinners pick up the chosen time
    (component as unknown as { syncFromValue(): void }).syncFromValue();
    const bump = (dir: 1 | -1) => {
      (component as unknown as { bump(key: 'start', unit: 'm', dir: 1 | -1): void }).bump('start', 'm', dir);
      return (component.value() as Date).getMinutes();
    };
    expect(bump(1)).toBe(45);
    expect(bump(1)).toBe(50);
    expect(bump(-1)).toBe(45);

    fixture.componentRef.setInput('stepMinute', 1);
    expect(bump(1)).toBe(46);
  });
});

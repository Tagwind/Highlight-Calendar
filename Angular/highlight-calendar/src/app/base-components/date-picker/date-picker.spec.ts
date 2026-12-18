import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DatePicker } from './date-picker';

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

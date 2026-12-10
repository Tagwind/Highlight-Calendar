import { ComponentFixture, TestBed } from '@angular/core/testing';
import { TimePicker } from './time-picker';

describe('TimePicker', () => {
  let component: TimePicker;
  let fixture: ComponentFixture<TimePicker>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TimePicker],
    }).compileComponents();

    fixture = TestBed.createComponent(TimePicker);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('writes the typed time to value as HH:mm', async () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    input.value = '14:30';
    input.dispatchEvent(new Event('input'));
    await fixture.whenStable();

    expect(component.value()).toBe('14:30');
  });

  it('shows the value it is given', async () => {
    component.value.set('08:05');
    await fixture.whenStable();

    expect(fixture.nativeElement.querySelector('input').value).toBe('08:05');
  });
});

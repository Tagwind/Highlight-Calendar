import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarLinkSelect } from './calendar-link-select';

describe('CalendarLinkSelect', () => {
  let component: CalendarLinkSelect;
  let fixture: ComponentFixture<CalendarLinkSelect>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CalendarLinkSelect],
    }).compileComponents();

    fixture = TestBed.createComponent(CalendarLinkSelect);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

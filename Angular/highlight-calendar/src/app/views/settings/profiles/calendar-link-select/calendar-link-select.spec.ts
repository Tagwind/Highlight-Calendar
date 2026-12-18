import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarLinkSelectComponent } from './calendar-link-select';

describe('CalendarLinkSelect', () => {
  let component: CalendarLinkSelectComponent;
  let fixture: ComponentFixture<CalendarLinkSelectComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CalendarLinkSelectComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(CalendarLinkSelectComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

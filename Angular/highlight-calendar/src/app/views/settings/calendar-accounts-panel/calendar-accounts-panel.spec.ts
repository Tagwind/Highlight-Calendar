import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CalendarAccountsPanel } from './calendar-accounts-panel';

describe('CalendarAccountsPanel', () => {
  let component: CalendarAccountsPanel;
  let fixture: ComponentFixture<CalendarAccountsPanel>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CalendarAccountsPanel],
    }).compileComponents();

    fixture = TestBed.createComponent(CalendarAccountsPanel);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

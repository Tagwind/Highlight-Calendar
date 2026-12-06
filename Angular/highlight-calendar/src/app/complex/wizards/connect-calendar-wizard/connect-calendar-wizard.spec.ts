import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ConnectCalendarWizard } from './connect-calendar-wizard';

describe('ConnectCalendarWizard', () => {
  let component: ConnectCalendarWizard;
  let fixture: ComponentFixture<ConnectCalendarWizard>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ConnectCalendarWizard],
    }).compileComponents();

    fixture = TestBed.createComponent(ConnectCalendarWizard);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

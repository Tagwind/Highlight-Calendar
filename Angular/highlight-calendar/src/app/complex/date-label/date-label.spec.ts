import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DateLabel } from './date-label';

describe('DateLabel', () => {
  let component: DateLabel;
  let fixture: ComponentFixture<DateLabel>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [DateLabel],
    }).compileComponents();

    fixture = TestBed.createComponent(DateLabel);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

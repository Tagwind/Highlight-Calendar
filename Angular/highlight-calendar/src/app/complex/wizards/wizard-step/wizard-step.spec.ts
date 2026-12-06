import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WizardStep } from './wizard-step';

describe('WizardStep', () => {
  let component: WizardStep;
  let fixture: ComponentFixture<WizardStep>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [WizardStep],
    }).compileComponents();

    fixture = TestBed.createComponent(WizardStep);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

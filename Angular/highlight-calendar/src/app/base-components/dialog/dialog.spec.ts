import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Dialog } from './dialog';

describe('Dialog', () => {
  let component: Dialog;
  let fixture: ComponentFixture<Dialog>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Dialog],
    }).compileComponents();

    fixture = TestBed.createComponent(Dialog);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('just appears by default', () => {
    expect(fixture.nativeElement.querySelector('dialog').getAttribute('data-animation')).toBe('none');
  });

  it('passes the chosen slide direction to the dialog', async () => {
    for (const direction of ['top', 'bottom', 'left', 'right'] as const) {
      fixture.componentRef.setInput('animation', direction);
      await fixture.whenStable();
      expect(fixture.nativeElement.querySelector('dialog').getAttribute('data-animation')).toBe(direction);
    }
  });
});

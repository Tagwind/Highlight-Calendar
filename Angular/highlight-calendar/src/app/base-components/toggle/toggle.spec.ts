import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Toggle } from './toggle';

describe('Toggle', () => {
  let component: Toggle;
  let fixture: ComponentFixture<Toggle>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Toggle],
    }).compileComponents();

    fixture = TestBed.createComponent(Toggle);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('flips when clicked and reports it through aria-checked', async () => {
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    expect(button.getAttribute('aria-checked')).toBe('false');

    button.click();
    await fixture.whenStable();

    expect(component.checked()).toBe(true);
    expect(button.getAttribute('aria-checked')).toBe('true');
  });

  it('does not flip while disabled', async () => {
    fixture.componentRef.setInput('disabled', true);
    await fixture.whenStable();

    fixture.nativeElement.querySelector('button').click();

    expect(component.checked()).toBe(false);
  });
});

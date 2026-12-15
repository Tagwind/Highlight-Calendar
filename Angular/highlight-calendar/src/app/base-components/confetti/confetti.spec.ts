import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Confetti } from './confetti';

describe('Confetti', () => {
  let fixture: ComponentFixture<Confetti>;
  const pieces = () => Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.piece'));

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Confetti] }).compileComponents();
    fixture = TestBed.createComponent(Confetti);
  });

  it('draws nothing while it is not active', async () => {
    fixture.componentRef.setInput('active', false);
    await fixture.whenStable();
    expect(pieces()).toHaveLength(0);
  });

  it('draws confetti and emoji when active, and a new throw each time it turns on', async () => {
    fixture.componentRef.setInput('count', 6);
    fixture.componentRef.setInput('emojis', ['🎈']);
    fixture.componentRef.setInput('emojiCount', 2);
    await fixture.whenStable();
    expect(pieces()).toHaveLength(8);
    expect(pieces().filter((p) => p.classList.contains('piece--emoji'))).toHaveLength(2);
    expect(pieces().filter((p) => p.textContent === '🎈')).toHaveLength(2);

    const firstThrow = pieces().map((p) => p.style.cssText);
    fixture.componentRef.setInput('active', false);
    await fixture.whenStable();
    expect(pieces()).toHaveLength(0);

    fixture.componentRef.setInput('active', true);
    await fixture.whenStable();
    expect(pieces().map((p) => p.style.cssText)).not.toEqual(firstThrow);
  });

  it('can throw just once', async () => {
    fixture.componentRef.setInput('repeat', false);
    await fixture.whenStable();
    expect(fixture.nativeElement.style.getPropertyValue('--iterations')).toBe('1');
  });
});

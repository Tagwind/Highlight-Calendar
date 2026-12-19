import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WordBoard } from './word-board';

describe('WordBoard', () => {
  let fixture: ComponentFixture<WordBoard>;
  const el = () => fixture.nativeElement as HTMLElement;
  const rowEls = () => Array.from(el().querySelectorAll('.row'));
  const rowClasses = (row: number) =>
    Array.from(rowEls()[row].querySelectorAll('.tile')).map(
      (t) => ['correct', 'present', 'absent'].find((s) => t.classList.contains(`tile--${s}`)) ?? '',
    );

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WordBoard] }).compileComponents();
    fixture = TestBed.createComponent(WordBoard);
  });

  it('colors guessed rows as scored, shows the typed row, and pads to the number of guesses', async () => {
    fixture.componentRef.setInput('rows', [
      { guess: 'cater', states: ['correct', 'present', 'absent', 'present', 'present'] },
    ]);
    fixture.componentRef.setInput('current', 'cr');
    await fixture.whenStable();
    expect(rowEls()).toHaveLength(6);
    expect(rowClasses(0)).toEqual(['correct', 'present', 'absent', 'present', 'present']);
    expect(rowEls()[1].textContent!.replace(/\s/g, '')).toBe('cr');
    expect(rowClasses(1)).toEqual(['', '', '', '', '']);
  });

  it('fits shorter words (the easier difficulties)', async () => {
    fixture.componentRef.setInput('rows', []);
    fixture.componentRef.setInput('length', 4);
    await fixture.whenStable();
    expect(rowEls()[0].querySelectorAll('.tile')).toHaveLength(4);
    expect(el().style.getPropertyValue('--letters')).toBe('4');
  });

  it('has no typing row once the game is over', async () => {
    fixture.componentRef.setInput('rows', [{ guess: 'crane', states: Array(5).fill('correct') }]);
    fixture.componentRef.setInput('current', 'x');
    fixture.componentRef.setInput('typing', false);
    await fixture.whenStable();
    expect(el().textContent).not.toContain('x');
  });

  it('shakes the typing row each time asked', async () => {
    fixture.componentRef.setInput('rows', []);
    fixture.componentRef.setInput('shake', 1);
    await fixture.whenStable();
    expect(el().querySelector('.row')!.classList).toContain('row--shake');
    fixture.componentRef.setInput('shake', 2);
    await fixture.whenStable();
    expect(el().querySelector('.row')!.classList).toContain('row--shake-again');
  });
});

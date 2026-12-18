import { ComponentFixture, TestBed } from '@angular/core/testing';
import { WordBoard } from './word-board';

describe('WordBoard', () => {
  let fixture: ComponentFixture<WordBoard>;
  const el = () => fixture.nativeElement as HTMLElement;
  const rowClasses = (row: number) =>
    Array.from(el().querySelectorAll('.row')[row].querySelectorAll('.tile')).map(
      (t) => ['correct', 'present', 'absent'].find((s) => t.classList.contains(`tile--${s}`)) ?? '',
    );

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WordBoard] }).compileComponents();
    fixture = TestBed.createComponent(WordBoard);
    fixture.componentRef.setInput('answer', 'crane');
  });

  it('colors guessed rows, shows the typed row, and pads to six rows', async () => {
    fixture.componentRef.setInput('guesses', ['cater']);
    fixture.componentRef.setInput('current', 'cr');
    await fixture.whenStable();
    expect(el().querySelectorAll('.row')).toHaveLength(6);
    expect(rowClasses(0)).toEqual(['correct', 'present', 'absent', 'present', 'present']);
    expect(el().querySelectorAll('.row')[1].textContent!.replace(/\s/g, '')).toBe('cr');
    expect(rowClasses(1)).toEqual(['', '', '', '', '']);
  });

  it('has no typing row once the word is solved', async () => {
    fixture.componentRef.setInput('guesses', ['crane']);
    fixture.componentRef.setInput('current', 'x');
    await fixture.whenStable();
    expect(el().textContent).not.toContain('x');
  });

  it('shakes the typing row each time asked', async () => {
    fixture.componentRef.setInput('guesses', []);
    fixture.componentRef.setInput('shake', 1);
    await fixture.whenStable();
    expect(el().querySelector('.row')!.classList).toContain('row--shake');
    fixture.componentRef.setInput('shake', 2);
    await fixture.whenStable();
    expect(el().querySelector('.row')!.classList).toContain('row--shake-again');
  });
});

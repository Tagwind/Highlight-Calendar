import { ComponentFixture, TestBed } from '@angular/core/testing';
import { LetterState } from '../../utils/word-game';
import { WordKeyboard } from './word-keyboard';

describe('WordKeyboard', () => {
  let fixture: ComponentFixture<WordKeyboard>;
  const key = (label: string) =>
    fixture.nativeElement.querySelector(`.key[aria-label^="${label}"]`) as HTMLButtonElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [WordKeyboard] }).compileComponents();
    fixture = TestBed.createComponent(WordKeyboard);
  });

  it('has every letter plus enter and delete, and tells which was pressed', async () => {
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelectorAll('.key')).toHaveLength(28);
    const pressed: string[] = [];
    fixture.componentInstance.pressed.subscribe((k) => pressed.push(k));
    key('q').click();
    key('Enter').click();
    key('Delete').click();
    expect(pressed).toEqual(['q', 'enter', 'backspace']);
  });

  it('colors letters by how they have done', async () => {
    fixture.componentRef.setInput(
      'states',
      new Map<string, LetterState>([
        ['a', 'correct'],
        ['b', 'absent'],
      ]),
    );
    await fixture.whenStable();
    expect(key('a').classList).toContain('key--correct');
    expect(key('a').getAttribute('aria-label')).toBe('a, in the right spot');
    expect(key('b').classList).toContain('key--absent');
    expect(key('c').className).toBe('key');
  });
});

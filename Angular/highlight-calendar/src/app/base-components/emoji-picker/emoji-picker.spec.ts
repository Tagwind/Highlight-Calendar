import { ComponentFixture, TestBed } from '@angular/core/testing';
import { EmojiPicker } from './emoji-picker';

describe('EmojiPicker', () => {
  let fixture: ComponentFixture<EmojiPicker>;
  const picks = () => Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('.pick'));
  const box = () => fixture.nativeElement.querySelector('.box') as HTMLInputElement;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [EmojiPicker] }).compileComponents();
    fixture = TestBed.createComponent(EmojiPicker);
    fixture.componentRef.setInput('options', ['🍦', '🎮']);
    await fixture.whenStable();
  });

  it('picks a quick emoji, and clears it when tapped again', async () => {
    picks()[1].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('🎮');
    expect(picks()[1].getAttribute('aria-pressed')).toBe('true');
    expect(box().value).toBe('🎮');

    picks()[1].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('');
  });

  it('takes a typed emoji', async () => {
    box().value = '🦄';
    box().dispatchEvent(new Event('input'));
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('🦄');
  });
});

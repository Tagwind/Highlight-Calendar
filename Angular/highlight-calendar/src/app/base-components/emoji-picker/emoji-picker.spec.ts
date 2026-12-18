import { ComponentFixture, TestBed } from '@angular/core/testing';
import { loadEmojiCategories } from './emoji-data';
import { EmojiPicker } from './emoji-picker';

describe('EmojiPicker', () => {
  let fixture: ComponentFixture<EmojiPicker>;
  const el = () => fixture.nativeElement as HTMLElement;
  const trigger = () => el().querySelector('.trigger') as HTMLButtonElement;
  const tiles = () => Array.from(el().querySelectorAll<HTMLButtonElement>('.tile'));
  const tile = (emoji: string) => tiles().find((t) => t.dataset['emoji'] === emoji);
  const search = () => el().querySelector('.search__input') as HTMLInputElement;

  async function openPicker() {
    trigger().click();
    await loadEmojiCategories();
    await fixture.whenStable();
  }

  async function type(text: string) {
    search().value = text;
    search().dispatchEvent(new Event('input'));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [EmojiPicker] }).compileComponents();
    fixture = TestBed.createComponent(EmojiPicker);
    fixture.componentRef.setInput('options', ['🍦', '🎮']);
    await fixture.whenStable();
  });

  it('shows the placeholder until an emoji is picked, then shows the emoji', async () => {
    expect(trigger().textContent).toContain('Optional');
    expect(el().querySelector('.search__input')).toBeNull();

    await openPicker();
    tile('🎮')!.click();
    await fixture.whenStable();

    expect(fixture.componentInstance.value()).toBe('🎮');
    expect(trigger().querySelector('.trigger__emoji')?.textContent).toContain('🎮');
    expect(el().querySelector('.search__input')).toBeNull();
  });

  it('lists the quick picks first, then every category', async () => {
    await openPicker();
    const sections = Array.from(el().querySelectorAll<HTMLElement>('[data-category]')).map(
      (s) => s.dataset['category'],
    );
    expect(sections[0]).toBe('suggested');
    expect(sections).toContain('food');
    expect(tiles().length).toBeGreaterThan(1000);
  });

  it('marks the chosen emoji', async () => {
    fixture.componentRef.setInput('value', '🍦');
    await openPicker();
    expect(tile('🍦')!.getAttribute('aria-pressed')).toBe('true');
    expect(tile('🎮')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('searches by name and tags, and Enter picks the first match', async () => {
    await openPicker();
    await type('pizza');
    expect(tiles().map((t) => t.dataset['emoji'])).toContain('🍕');
    expect(tiles().length).toBeLessThan(10);

    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe(tiles()[0]?.dataset['emoji'] ?? '🍕');
  });

  it('says when nothing matches', async () => {
    await openPicker();
    await type('zzqqxx');
    expect(tiles().length).toBe(0);
    expect(el().querySelector('.note')?.textContent).toContain('No emoji match');
  });

  it('takes a pasted emoji', async () => {
    await openPicker();
    await type('🫠');
    tiles()[0].click();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('🫠');
  });

  it('clears the choice', async () => {
    fixture.componentRef.setInput('value', '🍦');
    await openPicker();
    (el().querySelector('.footer__clear') as HTMLButtonElement).click();
    await fixture.whenStable();
    expect(fixture.componentInstance.value()).toBe('');
    expect(trigger().textContent).toContain('Optional');
  });

  it('closes on Escape', async () => {
    await openPicker();
    search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await fixture.whenStable();
    expect(el().querySelector('.search__input')).toBeNull();
  });
});

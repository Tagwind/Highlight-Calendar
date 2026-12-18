import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Chip } from './chip';

@Component({
  imports: [Chip],
  template: `
    <hl-chip id="plain" emoji="🎃">Halloween</hl-chip>
    <hl-chip id="count" size="sm" variant="solid" tone="#65a30d">3</hl-chip>
    <button hl-chip id="button" type="button" icon="plus" selected (click)="clicks = clicks + 1">Add</button>
  `,
})
class Host {
  clicks = 0;
}

describe('Chip', () => {
  function render() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    return { fixture, get: (id: string) => el.querySelector<HTMLElement>('#' + id)! };
  }

  it('is an outlined, medium pill by default, with its emoji before the content', () => {
    const { get } = render();
    const chip = get('plain');
    expect(chip.dataset['variant']).toBe('outline');
    expect(chip.dataset['size']).toBe('md');
    expect(chip.querySelector('.emoji')?.textContent).toBe('🎃');
    expect(chip.textContent?.trim()).toBe('🎃Halloween');
  });

  it('takes a variant, size and tone', () => {
    const { get } = render();
    const chip = get('count');
    expect(chip.dataset['variant']).toBe('solid');
    expect(chip.dataset['size']).toBe('sm');
    expect(chip.style.getPropertyValue('--chip-tone')).toBe('#65a30d');
  });

  it('stays a real button when put on one', () => {
    const { fixture, get } = render();
    const button = get('button');
    expect(button.tagName).toBe('BUTTON');
    expect(button.classList).toContain('selected');
    expect(button.querySelector('hl-icon')).not.toBeNull();
    button.click();
    expect(fixture.componentInstance.clicks).toBe(1);
  });
});

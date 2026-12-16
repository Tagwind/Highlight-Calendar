import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Toast } from './toast';

describe('Toast', () => {
  let fixture: ComponentFixture<Toast>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [Toast] }).compileComponents();
    fixture = TestBed.createComponent(Toast);
    fixture.componentRef.setInput('title', 'Saved');
    await fixture.whenStable();
  });

  it('announces errors as alerts', async () => {
    const host: HTMLElement = fixture.nativeElement;
    expect(host.getAttribute('role')).toBe('status');
    fixture.componentRef.setInput('kind', 'error');
    await fixture.whenStable();
    expect(host.getAttribute('role')).toBe('alert');
    expect(host.classList).toContain('toast--error');
  });

  it('emits dismissed when closed', () => {
    let closed = false;
    fixture.componentInstance.dismissed.subscribe(() => (closed = true));
    (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.toast__close')!.click();
    expect(closed).toBe(true);
  });
});

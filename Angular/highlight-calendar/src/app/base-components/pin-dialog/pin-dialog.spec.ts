import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PinDialog } from './pin-dialog';

describe('PinDialog', () => {
  let component: PinDialog;
  let fixture: ComponentFixture<PinDialog>;
  let entered: string[];

  const el = () => fixture.nativeElement as HTMLElement;
  const key = (label: string) =>
    [...el().querySelectorAll<HTMLButtonElement>('.pin__key')].find((b) => b.textContent!.trim() === label)!;
  const filled = () => el().querySelectorAll('.pin__dot--filled').length;

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(async () => {
    vi.useFakeTimers();
    await TestBed.configureTestingModule({ imports: [PinDialog] }).compileComponents();
    fixture = TestBed.createComponent(PinDialog);
    component = fixture.componentInstance;
    entered = [];
    component.entered.subscribe((pin) => entered.push(pin));
    component.open.set(true);
    fixture.detectChanges();
  });

  afterEach(() => vi.useRealTimers());

  it('fills a dot per digit and sends the PIN once all four are in', () => {
    key('1').click();
    key('2').click();
    fixture.detectChanges();
    expect(filled()).toBe(2);

    key('3').click();
    key('0').click();
    vi.advanceTimersByTime(200);
    fixture.detectChanges();

    expect(entered).toEqual(['1230']);
    expect(filled()).toBe(0);
  });

  it('takes digits typed on a keyboard, and Backspace takes the last one away', () => {
    for (const k of ['4', '5', 'Backspace', '6', '7', '8']) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: k }));
    }
    vi.advanceTimersByTime(200);

    expect(entered).toEqual(['4678']);
  });

  it('ignores the pad while busy', () => {
    fixture.componentRef.setInput('busy', true);
    fixture.detectChanges();
    for (const k of ['1', '2', '3', '4']) key(k).click();
    vi.advanceTimersByTime(200);

    expect(entered).toEqual([]);
  });

  it('shows the error it is given', () => {
    fixture.componentRef.setInput('error', 'Wrong PIN');
    fixture.detectChanges();

    expect(el().querySelector('[role="alert"]')!.textContent).toContain('Wrong PIN');
  });
});

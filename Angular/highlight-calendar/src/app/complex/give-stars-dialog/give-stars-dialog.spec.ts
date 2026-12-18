import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { GiveStarsInput } from '../../models';
import { IconService, ProfileService, RewardService, ToastService } from '../../services';
import { GiveStarsDialog } from './give-stars-dialog';

describe('GiveStarsDialog', () => {
  let fixture: ComponentFixture<GiveStarsDialog>;
  let sent: GiveStarsInput[];
  let failWith: string | null;
  let toasts: string[];

  const el = () => fixture.nativeElement as HTMLElement;
  const buttons = () => [...el().querySelectorAll('button')];
  const button = (text: string) => buttons().find((b) => b.textContent!.trim() === text)!;
  const submit = async () => {
    el().querySelector('form')!.dispatchEvent(new Event('submit'));
    await fixture.whenStable();
    fixture.detectChanges();
  };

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
    sent = [];
    failWith = null;
    toasts = [];
    const profiles = [
      { id: 1, name: 'Emma', color: '#123456', icon: null },
      { id: 2, name: 'Jack', color: '#654321', icon: null },
    ];
    await TestBed.configureTestingModule({
      imports: [GiveStarsDialog],
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        { provide: ProfileService, useValue: { profiles: { value: signal(profiles), reload: () => undefined } } },
        {
          provide: RewardService,
          useValue: {
            boards: {
              value: signal([
                { profile_id: 1, stars: 7, rewards: [] },
                { profile_id: 2, stars: 2, rewards: [] },
              ]),
              reload: () => undefined,
            },
            giveStars: async (input: GiveStarsInput) => {
              if (failWith) throw new Error(failWith);
              sent.push(input);
              return { stars: [] };
            },
          },
        },
        { provide: ToastService, useValue: { show: (t: { title: string }) => toasts.push(t.title) } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(GiveStarsDialog);
    fixture.componentRef.setInput('open', true);
    await fixture.whenStable();
    fixture.detectChanges();
  });

  it('shows each profile’s stars now', () => {
    const stars = [...el().querySelectorAll('.profile__stars')].map((s) => s.textContent!.trim());
    expect(stars).toEqual(['7', '2']);
  });

  it('asks for a profile before saving', async () => {
    await submit();
    expect(sent).toEqual([]);
    expect(el().textContent).toContain('Choose at least one profile.');
  });

  it('gives the chosen amount to everyone chosen', async () => {
    button('Choose everyone').click();
    button('5').click();
    fixture.detectChanges();
    expect(el().querySelector('.save')!.textContent!.trim()).toBe('Give 5 stars');
    await submit();
    expect(sent).toEqual([{ profile_ids: [1, 2], amount: 5 }]);
    expect(toasts).toEqual(['⭐ Gave 5 stars to Emma and Jack']);
    expect(fixture.componentInstance.open()).toBe(false);
  });

  it('takes stars away as a negative amount, and shows why it was refused', async () => {
    failWith = 'Jack only has 2 stars';
    button('Take away').click();
    button('Choose everyone').click();
    button('+').click();
    fixture.detectChanges();
    await submit();
    expect(el().querySelector('.problem')!.textContent).toContain('Jack only has 2 stars');

    failWith = null;
    await submit();
    expect(sent).toEqual([{ profile_ids: [1, 2], amount: -2 }]);
  });
});

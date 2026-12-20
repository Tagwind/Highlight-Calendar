import { Component, input, model, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RewardFormDialog } from '../../complex/reward-form-dialog/reward-form-dialog';
import { RewardBoard } from '../../models';
import { IconService, ProfileService, RewardService } from '../../services';
import { CompanionRewards } from './companion-rewards';

/** Stands in for the reward form, which loads from the server. */
@Component({ selector: 'hl-reward-form-dialog', template: '' })
class FakeRewardForm {
  readonly open = model(false);
  readonly rewardId = input<number | null>(null);
}

describe('CompanionRewards', () => {
  let fixture: ComponentFixture<CompanionRewards>;
  const el = () => fixture.nativeElement as HTMLElement;
  const form = () =>
    fixture.debugElement.query((d) => d.componentInstance instanceof FakeRewardForm)
      .componentInstance as FakeRewardForm;

  beforeEach(async () => {
    const boards: RewardBoard[] = [
      {
        profile_id: 1,
        stars: 12,
        rewards: [
          { id: 10, profile_id: 1, title: 'Ice cream', emoji: '🍦', stars: 20, redeemed_at: null },
          { id: 11, profile_id: 1, title: 'Old movie', emoji: null, stars: 5, redeemed_at: '2026-12-01T10:00:00Z' },
        ],
      },
      { profile_id: 2, stars: 3, rewards: [] },
    ];
    await TestBed.configureTestingModule({
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: RewardService,
          useValue: {
            boards: {
              value: signal(boards),
              hasValue: () => true,
              isLoading: () => false,
              error: () => undefined,
              reload() {},
            },
          },
        },
        {
          provide: ProfileService,
          useValue: {
            profiles: {
              value: signal([
                { id: 1, name: 'Emma', color: '#123456', icon: null },
                { id: 2, name: 'Jack', color: '#654321', icon: null },
              ]),
            },
          },
        },
      ],
      imports: [CompanionRewards],
    })
      .overrideComponent(CompanionRewards, {
        remove: { imports: [RewardFormDialog] },
        add: { imports: [FakeRewardForm] },
      })
      .compileComponents();
    fixture = TestBed.createComponent(CompanionRewards);
    await fixture.whenStable();
  });

  it('lists the rewards still being saved for, by profile; redeemed ones and empty profiles are left out', () => {
    const titles = [...el().querySelectorAll('.group__title')].map((h) => h.textContent!.replace(/\s+/g, ' ').trim());
    expect(titles).toEqual(['E Emma 12']);
    expect(el().textContent).toContain('Ice cream');
    expect(el().textContent).not.toContain('Old movie');
  });

  it('opens a tapped reward in the form, and + opens an empty one', async () => {
    el().querySelector<HTMLButtonElement>('.reward')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(form().open()).toBe(true);
    expect(form().rewardId()).toBe(10);

    form().open.set(false);
    await fixture.whenStable();
    el().querySelector<HTMLButtonElement>('hl-fab button')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(form().open()).toBe(true);
    expect(form().rewardId()).toBeNull();
  });
});

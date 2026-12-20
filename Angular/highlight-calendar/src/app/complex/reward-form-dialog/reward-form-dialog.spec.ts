import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AppSettingsService, ConfirmService, IconService, ProfileService, RewardService } from '../../services';
import { RewardFormDialog } from './reward-form-dialog';

/** Reaches the form's state and steps, which are protected. */
interface FormInside {
  title: ReturnType<typeof signal<string>>;
  stars: ReturnType<typeof signal<string>>;
  profileIds: ReturnType<typeof signal<number[]>>;
  pinOpen: ReturnType<typeof signal<boolean>>;
  pinError: ReturnType<typeof signal<string | null>>;
  onSubmit(event: Event, input: HTMLInputElement): Promise<void>;
  onPin(pin: string): Promise<void>;
}

describe('RewardFormDialog star PIN', () => {
  let fixture: ComponentFixture<RewardFormDialog>;
  let form: FormInside;
  let calls: string[];
  let pinOn: boolean;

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
    calls = [];
    pinOn = true;
    await TestBed.configureTestingModule({
      imports: [RewardFormDialog],
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: RewardService,
          useValue: {
            get: async (id: number) => ({ id, profile_id: 7, title: 'Ice cream', emoji: null, stars: 20 }),
            create: async () => void calls.push('create'),
            update: async (_id: number, body: { stars: number }) => void calls.push(`update ${body.stars}`),
            remove: async () => void calls.push('remove'),
          },
        },
        {
          provide: ProfileService,
          useValue: { profiles: { value: signal([{ id: 7, name: 'Emma', color: '#123', icon: null }]), reload() {} } },
        },
        {
          provide: AppSettingsService,
          useValue: { starPin: () => pinOn, checkStarPin: async (pin: string) => pin === '1234' },
        },
        { provide: ConfirmService, useValue: { ask: async () => true } },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(RewardFormDialog);
    form = fixture.componentInstance as unknown as FormInside;
  });

  const open = async (rewardId: number | null, askStarPin = true) => {
    fixture.componentRef.setInput('rewardId', rewardId);
    fixture.componentRef.setInput('askStarPin', askStarPin);
    fixture.componentInstance.open.set(true);
    await fixture.whenStable();
  };
  const submit = () => form.onSubmit(new Event('submit'), document.createElement('input'));

  it('asks for the PIN before adding a reward, and saves it once the PIN is right', async () => {
    await open(null);
    form.title.set('Movie night');
    form.stars.set('30');
    form.profileIds.set([7]);
    await submit();
    expect(form.pinOpen()).toBe(true);
    expect(calls).toEqual([]);

    await form.onPin('9999');
    expect(form.pinError()).toContain('Wrong PIN');
    expect(calls).toEqual([]);

    await form.onPin('1234');
    expect(form.pinOpen()).toBe(false);
    expect(calls).toEqual(['create']);
  });

  it('asks when a reward’s price changes, but not for a new name', async () => {
    await open(5);
    form.title.set('Big ice cream');
    await submit();
    expect(form.pinOpen()).toBe(false);
    expect(calls).toEqual(['update 20']);

    form.stars.set('1');
    await submit();
    expect(form.pinOpen()).toBe(true);
    expect(calls).toEqual(['update 20']);
  });

  it('never asks in the companion app, or while the setting is off', async () => {
    await open(null, false);
    form.title.set('Movie night');
    form.stars.set('30');
    form.profileIds.set([7]);
    await submit();
    expect(calls).toEqual(['create']);

    pinOn = false;
    await open(null);
    form.title.set('Pizza');
    form.stars.set('10');
    form.profileIds.set([7]);
    await submit();
    expect(form.pinOpen()).toBe(false);
    expect(calls).toEqual(['create', 'create']);
  });
});

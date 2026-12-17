import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RewardBoard } from '../../models';
import { ConfirmService } from '../../services';
import { Rewards } from './rewards';

function answer(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const PROFILE = {
  id: 1,
  name: 'Emma',
  icon: null,
  color: '#3366ff',
  birth_date: null,
  calendar_ids: [],
  is_multiple: false,
  shared_calendar_ids: [],
  primary_calendar_ids: [],
};

describe('Rewards', () => {
  let fixture: ComponentFixture<Rewards>;
  let fetchMock: ReturnType<typeof vi.fn>;
  let boards: RewardBoard[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };

  beforeEach(async () => {
    boards = [
      {
        profile_id: 1,
        stars: 25,
        rewards: [{ id: 9, profile_id: 1, title: 'Ice cream', emoji: '🍦', stars: 20, redeemed_at: null }],
      },
    ];
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === '/api/profiles') return Promise.resolve(answer(200, [PROFILE]));
      if (url === '/api/rewards') return Promise.resolve(answer(200, boards));
      if (url === '/api/rewards/9/redeem' && init?.method === 'POST') {
        return Promise.resolve(answer(200, { stars: 5, redeemed_at: '2026-12-17T14:00:00Z', emailed: true }));
      }
      if (url.startsWith('icons/')) return Promise.resolve(new Response('<svg></svg>'));
      return Promise.resolve(answer(200, {}));
    });
    vi.stubGlobal('fetch', fetchMock);
    await TestBed.configureTestingModule({ imports: [Rewards] }).compileComponents();
    fixture = TestBed.createComponent(Rewards);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows each profile with their stars and rewards', () => {
    expect(el().querySelector('hl-reward-card .name')?.textContent).toContain('Emma');
    expect(el().querySelector('hl-reward-card .total')?.textContent).toContain('25');
    expect(el().querySelector('.reward__title')?.textContent).toContain('Ice cream');
  });

  it('asks first, then redeems and celebrates', async () => {
    const ask = vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(true);
    el().querySelector<HTMLButtonElement>('.redeem')!.click();
    await settle();

    expect(ask).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledWith('/api/rewards/9/redeem', expect.objectContaining({ method: 'POST' }));
    const party = el().querySelector('.party');
    expect(party?.textContent).toContain('Congratulations, Emma!');
    expect(party?.textContent).toContain('Ice cream');
    expect(party?.querySelector('hl-confetti')).toBeTruthy();
    // The reward is now read only, and the stars went down
    expect(el().querySelector('.reward--redeemed')).toBeTruthy();
    expect(el().querySelector('.redeem')).toBeNull();
    expect(el().querySelector('hl-reward-card .total')?.textContent).toContain('5');

    el().querySelector<HTMLButtonElement>('.party__button')!.click();
    await settle();
    expect(el().querySelector('.party')).toBeNull();
  });

  it('redeems nothing when the question is answered no', async () => {
    vi.spyOn(TestBed.inject(ConfirmService), 'ask').mockResolvedValue(false);
    el().querySelector<HTMLButtonElement>('.redeem')!.click();
    await settle();
    expect(fetchMock).not.toHaveBeenCalledWith('/api/rewards/9/redeem', expect.anything());
    expect(el().querySelector('.party')).toBeNull();
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Reward, RewardBoard } from '../../models';
import { RewardCard } from './reward-card';

const reward = (id: number, stars: number, redeemed_at: string | null = null): Reward => ({
  id,
  profile_id: 1,
  title: `Reward ${id}`,
  emoji: id === 1 ? '🍦' : null,
  stars,
  redeemed_at,
});

describe('RewardCard', () => {
  let fixture: ComponentFixture<RewardCard>;
  const el = () => fixture.nativeElement as HTMLElement;
  const items = () => Array.from(el().querySelectorAll<HTMLElement>('.reward'));

  async function show(board: RewardBoard) {
    fixture.componentRef.setInput('board', board);
    await fixture.whenStable();
  }

  beforeEach(async () => {
    // The star icon is fetched
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('<svg></svg>'))),
    );
    await TestBed.configureTestingModule({ imports: [RewardCard] }).compileComponents();
    fixture = TestBed.createComponent(RewardCard);
    fixture.componentRef.setInput('profile', { id: 1, name: 'Emma', color: '#3366ff', icon: null });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows the stars, and a bar of how far along each reward is', async () => {
    await show({ profile_id: 1, stars: 5, rewards: [reward(1, 20), reward(2, 40)] });
    expect(el().querySelector('.total')?.textContent).toContain('5');
    expect(items()).toHaveLength(2);
    expect(items()[0].querySelector('.reward__emoji')?.textContent).toBe('🍦');
    expect(items()[0].querySelector('.progress__text')?.textContent).toContain('5 / 20');
    expect((items()[0].querySelector('.progress__fill') as HTMLElement).style.width).toBe('25%');
    expect(el().querySelector('.redeem')).toBeNull();
  });

  it('fills the bar and offers Redeem once there are enough stars', async () => {
    await show({ profile_id: 1, stars: 30, rewards: [reward(1, 20), reward(2, 40)] });
    const [ready, notYet] = items();
    expect((ready.querySelector('.progress__fill') as HTMLElement).style.width).toBe('100%');
    expect(ready.querySelector('.progress__text')?.textContent).toContain('20 / 20');
    expect(notYet.querySelector('.redeem')).toBeNull();

    const redeemed: Reward[] = [];
    fixture.componentInstance.redeem.subscribe((r) => redeemed.push(r));
    (ready.querySelector('.redeem') as HTMLButtonElement).click();
    expect(redeemed.map((r) => r.id)).toEqual([1]);
  });

  it('redeems a reward when it is tapped once there are enough stars, and does nothing before', async () => {
    await show({ profile_id: 1, stars: 30, rewards: [reward(1, 20), reward(2, 40)] });
    const redeemed: Reward[] = [];
    fixture.componentInstance.redeem.subscribe((r) => redeemed.push(r));
    const [ready, notYet] = items().map((item) => item.querySelector('.reward__top') as HTMLButtonElement);
    notYet.click();
    expect(notYet.disabled).toBe(true);
    ready.click();
    expect(redeemed.map((r) => r.id)).toEqual([1]);
  });

  it('lists redeemed rewards read only, with no Redeem or edit button', async () => {
    await show({ profile_id: 1, stars: 100, rewards: [reward(1, 20, '2026-12-17T14:00:00Z')] });
    const done = el().querySelector('.reward--redeemed') as HTMLElement;
    expect(done).toBeTruthy();
    expect(done.querySelector('button')).toBeNull();
    expect(el().querySelector('.section__toggle')?.textContent).toContain('Redeemed (1)');
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PendingEvent } from '../../models';
import { NotificationService } from '../../services/notification.service';
import { PendingEventsService } from '../../services/pending-events.service';
import { ReviewChip } from './review-chip';

describe('ReviewChip', () => {
  let fixture: ComponentFixture<ReviewChip>;
  let pending: PendingEventsService;
  const chip = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button');

  async function waiting(count: number) {
    pending.items.set(Array.from({ length: count }, (_, i) => ({ id: i + 1 }) as PendingEvent));
    await fixture.whenStable();
  }

  beforeEach(async () => {
    // The pending list and the sparkles icon are fetched; nothing is waiting at first
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => Promise.resolve(url.includes('/api/') ? Response.json([]) : new Response('<svg></svg>'))),
    );
    await TestBed.configureTestingModule({ imports: [ReviewChip] }).compileComponents();
    pending = TestBed.inject(PendingEventsService);
    fixture = TestBed.createComponent(ReviewChip);
    await fixture.whenStable();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows nothing while no events are waiting', () => {
    expect(chip()).toBeNull();
  });

  it('counts the events waiting', async () => {
    await waiting(1);
    expect(chip()?.textContent?.trim()).toBe('1 event to review');
    await waiting(3);
    expect(chip()?.textContent?.trim()).toBe('3 events to review');
  });

  it('opens the review list, as the notification does', async () => {
    const opened = vi.fn();
    TestBed.inject(NotificationService).registerAction('open-review', opened);
    await waiting(2);
    chip()?.click();
    expect(opened).toHaveBeenCalledTimes(1);
  });

  it('loads what is waiting when it appears', () => {
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/pending-events'))).toBe(true);
  });
});

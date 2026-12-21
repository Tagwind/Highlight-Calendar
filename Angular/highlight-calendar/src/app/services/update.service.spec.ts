import { TestBed } from '@angular/core/testing';
import { LiveUpdatesService } from './live-updates.service';
import { UpdateService } from './update.service';

/** Reloads the page only when the server's build differs from the one the page was loaded with. */
describe('UpdateService', () => {
  let build: string;
  let reloads: number;
  let service: UpdateService;
  let onUpdates: (() => void) | undefined;

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(async () => {
    build = 'aaa';
    reloads = 0;
    onUpdates = undefined;
    vi.stubGlobal('fetch', async () => Response.json({ version: '1.0.0', commit: 'abc', build }));
    TestBed.configureTestingModule({
      providers: [
        {
          provide: LiveUpdatesService,
          useValue: {
            on: (_topics: unknown, reload: () => void) => {
              onUpdates = reload;
            },
          },
        },
      ],
    });
    service = TestBed.inject(UpdateService);
    vi.spyOn(service as unknown as { reloadPage: () => void }, 'reloadPage').mockImplementation(() => reloads++);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('stays on the same build', async () => {
    onUpdates!();
    await settle();
    expect(reloads).toBe(0);
  });

  it('reloads once when the server comes back with a new build', async () => {
    build = 'bbb';
    onUpdates!();
    await settle();
    onUpdates!();
    await settle();
    expect(reloads).toBe(1);
  });
});

import { TestBed } from '@angular/core/testing';
import { BasicsPanel } from './basics-panel';

describe('BasicsPanel', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function render(wallScreen: boolean) {
    vi.stubGlobal('fetch', async (url: string) =>
      url === '/api/settings/display'
        ? Response.json({ scale: 110, scales: [100, 110, 125, 150], wall_screen: wallScreen })
        : Response.json({}),
    );
    await TestBed.configureTestingModule({ imports: [BasicsPanel] }).compileComponents();
    const fixture = TestBed.createComponent(BasicsPanel);
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    return fixture.nativeElement as HTMLElement;
  }

  it('offers the wall screen size on a calendar with a wall screen, showing the saved size', async () => {
    const el = await render(true);
    expect(el.textContent).toContain('Wall screen size');
    expect(el.textContent).toContain('A little bigger (110%)');
  });

  it("leaves it out where there's no wall screen", async () => {
    const el = await render(false);
    expect(el.textContent).not.toContain('Wall screen size');
  });
});

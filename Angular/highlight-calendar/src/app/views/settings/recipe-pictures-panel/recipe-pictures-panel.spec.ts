import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RecipeSettings } from '../../../models';
import { RecipePicturesPanel } from './recipe-pictures-panel';

describe('RecipePicturesPanel', () => {
  let fixture: ComponentFixture<RecipePicturesPanel>;
  let saved: RecipeSettings;
  let patches: unknown[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const toggle = () => el().querySelector<HTMLElement>('[role="switch"][aria-label="Keep recipe pictures"]')!;

  beforeEach(async () => {
    saved = { keep_pictures: true, saved_pictures: 3, saved_bytes: 300 * 1024 };
    patches = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (url === '/api/settings/recipes' && init?.method === 'PATCH') {
        const body = JSON.parse(init.body as string);
        patches.push(body);
        saved = { ...saved, keep_pictures: body.keep_pictures };
      }
      return Response.json(saved);
    });
    await TestBed.configureTestingModule({ imports: [RecipePicturesPanel] }).compileComponents();
    fixture = TestBed.createComponent(RecipePicturesPanel);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('explains what keeping pictures does, says how much is kept, and switches it off', async () => {
    expect(el().textContent).toContain('stay if the website removes or moves its picture');
    expect(el().textContent).toContain('3 pictures kept, 300 KB');
    expect(toggle().getAttribute('aria-checked')).toBe('true');

    toggle().click();
    await settle();
    expect(patches).toEqual([{ keep_pictures: false }]);
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });
});

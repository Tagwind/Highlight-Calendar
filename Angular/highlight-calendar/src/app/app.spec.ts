import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { WordGameService } from './services';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  const links = (fixture: { nativeElement: HTMLElement }) =>
    [...fixture.nativeElement.querySelectorAll('.sidebar a.sidebar__link')].map((a) => a.textContent?.trim());

  it('shows the sidebar with a link to every screen, the Daily Word only once it is turned on', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    // A new install: the Daily Word is off
    expect(links(fixture)).toEqual([
      'Home',
      'Calendar',
      'Tasks',
      'Rewards',
      'Meals',
      'Smart Home',
      'Lists',
      'Sleep',
      'Settings',
    ]);

    const wordGame = TestBed.inject(WordGameService);
    wordGame.settings.set({ ...wordGame.settings.value(), enabled: true });
    await fixture.whenStable();
    expect(links(fixture)).toContain('Daily Word');
    expect(links(fixture).indexOf('Daily Word')).toBe(links(fixture).indexOf('Smart Home') + 1);
  });
});

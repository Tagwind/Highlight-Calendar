import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';
import { SmartHomeService, WordGameService } from './services';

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

  it('shows the sidebar with a link to every screen, Smart Home and the Daily Word only once turned on', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    // A new install: Smart Home and the Daily Word are off
    expect(links(fixture)).toEqual(['Home', 'Calendar', 'Tasks', 'Rewards', 'Meals', 'Lists', 'Sleep', 'Settings']);

    TestBed.inject(SmartHomeService).settings.set({
      ...TestBed.inject(SmartHomeService).settings.value(),
      enabled: true,
    });
    const wordGame = TestBed.inject(WordGameService);
    wordGame.settings.set({ ...wordGame.settings.value(), enabled: true });
    await fixture.whenStable();
    expect(links(fixture)).toEqual([
      'Home',
      'Calendar',
      'Tasks',
      'Rewards',
      'Meals',
      'Smart Home',
      'Daily Word',
      'Lists',
      'Sleep',
      'Settings',
    ]);

    // ...and off again
    TestBed.inject(SmartHomeService).settings.set({
      ...TestBed.inject(SmartHomeService).settings.value(),
      enabled: false,
    });
    await fixture.whenStable();
    expect(links(fixture)).not.toContain('Smart Home');
  });
});

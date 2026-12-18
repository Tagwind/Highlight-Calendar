import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { App } from './app';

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

  it('shows the sidebar with a link to every screen', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const links = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.sidebar a.sidebar__link')];
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      'Home',
      'Calendar',
      'Tasks',
      'Rewards',
      'Meals',
      'Smart Home',
      'Word Game',
      'Lists',
      'Sleep',
      'Settings',
    ]);
  });
});

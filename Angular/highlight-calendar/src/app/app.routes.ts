import { inject } from '@angular/core';
import { Router, Routes } from '@angular/router';
import { isPhoneSized } from './device';
import { SETUP_OPEN_KEY, SetupService } from './services/setup.service';
import { SmartHomeService } from './services/smart-home.service';

/**
 * Where the app opens: on a new install the setup wizard (the welcome screen on the wall display); after that the
 * companion app on a phone, Home everywhere else. Whether setup is done is loaded before the first navigation
 * (app.config.ts).
 */
const startPage = () => inject(SetupService).firstRunPage() ?? (isPhoneSized() ? 'companion' : 'home');

/** Google's sign-in comes back to the start page with a fragment: to the setup wizard if it was open, else Settings. */
const signInReturn = () => (sessionStorage.getItem(SETUP_OPEN_KEY) ? 'setup' : 'settings');

/** Lets the Smart Home screen open only once it is turned on in Settings; until then its address leads Home. */
async function smartHomeOn() {
  const smartHome = inject(SmartHomeService);
  const home = inject(Router).parseUrl('/home');
  return (await smartHome.isEnabled()) || home;
}

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    // Google OAuth returns to /#connect-wizard=..., which should land where the sign-in started
    redirectTo: ({ fragment }) =>
      fragment === 'calendar-accounts'
        ? 'settings'
        : fragment?.startsWith('connect-wizard=')
          ? signInReturn()
          : startPage(),
  },
  {
    path: 'setup',
    // The setup wizard, over the whole screen: on a new install, and from Settings
    data: { fullScreen: true, bare: true },
    loadComponent: () => import('./views/setup/setup').then((m) => m.Setup),
  },
  {
    path: 'welcome',
    // The wall display's first screen on a new install: a QR code to set up on a phone
    data: { fullScreen: true, bare: true },
    loadComponent: () => import('./views/welcome/welcome').then((m) => m.Welcome),
  },
  {
    path: 'companion',
    // The phone app: its own screen, without the sidebar or the header bar
    data: { companion: true },
    loadComponent: () => import('./views/companion/companion').then((m) => m.Companion),
  },
  {
    path: 'companion/settings',
    // Settings inside the phone app: a back bar to the tiles instead of the sidebar
    data: { companion: true, companionTitle: 'Settings' },
    loadComponent: () => import('./views/settings/settings').then((m) => m.Settings),
  },
  {
    path: 'companion/tasks',
    // Tasks are edited here, on the grown-ups' phone; the big screen only adds and completes them
    data: { companion: true, companionTitle: 'Tasks' },
    loadComponent: () => import('./views/companion-tasks/companion-tasks').then((m) => m.CompanionTasks),
  },
  {
    path: 'companion/rewards',
    // Rewards are edited here, on the grown-ups' phone; the big screen only adds and redeems them
    data: { companion: true, companionTitle: 'Rewards' },
    loadComponent: () => import('./views/companion-rewards/companion-rewards').then((m) => m.CompanionRewards),
  },
  {
    path: 'companion/calendar',
    // The calendar on the phone: a week as a list, to see what's on and change or delete events
    data: { companion: true, companionTitle: 'Calendar' },
    loadComponent: () => import('./views/companion-calendar/companion-calendar').then((m) => m.CompanionCalendar),
  },
  {
    path: 'companion/lists',
    // The lists on the phone, one at a time: the grocery list at the shop
    data: { companion: true, companionTitle: 'Lists' },
    loadComponent: () => import('./views/companion-lists/companion-lists').then((m) => m.CompanionLists),
  },
  {
    path: 'companion/meals',
    // The week's meals on the phone: plan, change, or ask Hermes to plan them
    data: { companion: true, companionTitle: 'Meal plan' },
    loadComponent: () => import('./views/companion-meals/companion-meals').then((m) => m.CompanionMeals),
  },
  {
    path: 'companion/recipes',
    // The recipe box on the phone: browse and read recipes, with links to their web pages
    data: { companion: true, companionTitle: 'Recipes' },
    loadComponent: () => import('./views/companion-recipes/companion-recipes').then((m) => m.CompanionRecipes),
  },
  {
    path: 'home',
    loadComponent: () => import('./views/home/home').then((m) => m.Home),
    // A holiday overlay shows over this screen in its season (app.html)
    data: { holidayOverlay: true },
  },
  {
    path: 'calendar',
    loadComponent: () => import('./views/calendar/calendar').then((m) => m.Calendar),
    // A holiday overlay shows over this screen in its season (app.html)
    data: { holidayOverlay: true },
  },
  {
    path: 'tasks',
    loadComponent: () => import('./views/tasks/tasks').then((m) => m.Tasks),
  },
  {
    path: 'rewards',
    loadComponent: () => import('./views/rewards/rewards').then((m) => m.Rewards),
  },
  {
    path: 'meals',
    loadComponent: () => import('./views/meals/meals').then((m) => m.Meals),
  },
  {
    path: 'lists',
    loadComponent: () => import('./views/lists/lists').then((m) => m.Lists),
  },
  {
    path: 'smarthome',
    canActivate: [smartHomeOn],
    loadComponent: () => import('./views/smart-home/smart-home').then((m) => m.SmartHome),
  },
  {
    path: 'wordgame',
    loadComponent: () => import('./views/word-game/word-game').then((m) => m.WordGame),
  },
  {
    path: 'sleep',
    // A photo slideshow over the whole screen: no sidebar, no header bar
    data: { fullScreen: true, bare: true },
    loadComponent: () => import('./views/sleep/sleep').then((m) => m.Sleep),
  },
  {
    path: 'settings',
    // Settings fills the whole area beside the sidebar: no header bar, no page padding
    data: { fullScreen: true },
    loadComponent: () => import('./views/settings/settings').then((m) => m.Settings),
  },
  { path: '**', redirectTo: startPage },
];

import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    pathMatch: 'full',
    // Google OAuth returns to /#calendar-accounts, which should land on Settings
    redirectTo: ({ fragment }) =>
      fragment === 'calendar-accounts' || fragment?.startsWith('connect-wizard=') ? 'settings' : 'calendar',
  },
  {
    path: 'home',
    loadComponent: () => import('./views/home/home').then((m) => m.Home),
  },
  {
    path: 'calendar',
    loadComponent: () => import('./views/calendar/calendar').then((m) => m.Calendar),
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
    loadComponent: () => import('./views/smart-home/smart-home').then((m) => m.SmartHome),
  },
  {
    path: 'wordgame',
    loadComponent: () => import('./views/word-game/word-game').then((m) => m.WordGame),
  },
  {
    path: 'settings',
    // Settings fills the whole area beside the sidebar: no header bar, no page padding
    data: { fullScreen: true },
    loadComponent: () => import('./views/settings/settings').then((m) => m.Settings),
  },
  { path: '**', redirectTo: 'calendar' },
];

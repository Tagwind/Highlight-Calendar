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
    path: 'calendar',
    loadComponent: () => import('./views/calendar/calendar').then((m) => m.Calendar),
  },
  {
    path: 'rewards',
    loadComponent: () => import('./views/rewards/rewards').then((m) => m.Rewards),
  },
  {
    path: 'settings',
    // Settings fills the whole area beside the sidebar: no header bar, no page padding
    data: { fullScreen: true },
    loadComponent: () => import('./views/settings/settings').then((m) => m.Settings),
  },
  { path: '**', redirectTo: 'calendar' },
];

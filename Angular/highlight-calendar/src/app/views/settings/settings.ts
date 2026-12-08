import { Component, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Theme, ThemeService } from '../../services/theme.service';
import { CalendarAccountsPanel } from './calendar-accounts-panel/calendar-accounts-panel';
import { Dialog } from '../../base-components/dialog/dialog';
import { ProfileFormComponent } from './profiles/profile-form/profile-form';

type SectionId = 'general' | 'profiles' | 'calendar' | 'notifications' | 'privacy';

@Component({
  selector: 'hl-settings',
  imports: [CalendarAccountsPanel, Dialog, ProfileFormComponent,],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class Settings {
  protected themeService = inject(ThemeService);
  private route = inject(ActivatedRoute);

  protected sections: { id: SectionId; label: string; icon: string }[] = [
    { id: 'general', label: 'General', icon: '⚙️' },
    { id: 'profiles', label: 'Profiles', icon: '👤' },
    { id: 'calendar', label: 'Calendars', icon: '📅' },
    { id: 'notifications', label: 'Notifications', icon: '🔔' },
    { id: 'privacy', label: 'Privacy', icon: '🔒' },
  ];

  protected themes: { value: Theme; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'indigo', label: 'Indigo' },
  ];

  // Landing from the Google OAuth redirect opens the Calendars section
  protected section = signal<SectionId>(this.initialSection());

  private initialSection(): SectionId {
    const f = this.route.snapshot.fragment ?? '';
    return f === 'calendar-accounts' || f.startsWith('connect-wizard=') ? 'calendar' : 'general';
  }
}
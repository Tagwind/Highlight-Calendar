import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Theme, ThemeService } from '../../services/theme.service';
import { CalendarAccountsPanel } from './calendar-accounts-panel/calendar-accounts-panel';
import { Profiles } from './profiles/profiles';
import { DropDown, DropDownOption, TextInput, Toggle } from '../../base-components';
import { canonicalTimeZone, deviceTimeZone, timeZoneList } from '../../utils/time-utils';
import { AppSettingsService, CALENDAR_NAME_MAX, DEFAULT_CALENDAR_NAME } from '../../services';

type SectionId = 'general' | 'profiles' | 'calendar' | 'notifications' | 'privacy';

@Component({
  selector: 'hl-settings',
  imports: [CalendarAccountsPanel, DropDown, Profiles, TextInput, Toggle],
  templateUrl: './settings.html',
  styleUrl: './settings.scss',
})
export class Settings {
  protected themeService = inject(ThemeService);
  private route = inject(ActivatedRoute);
  protected appSettings = inject(AppSettingsService);
  protected readonly nameMax = CALENDAR_NAME_MAX;
  protected readonly nameDefault = DEFAULT_CALENDAR_NAME;

  protected readonly deviceZone = deviceTimeZone();
  protected readonly zoneOptions = timeZoneList();
  protected readonly timeFormatOptions: DropDownOption[] = [
    { value: '12', label: '12-hour (3:30 PM)' },
    { value: '24', label: '24-hour (15:30)' },
  ];

  // What the user is typing in the time zone field; null means show the saved zone
  private zoneDraft = signal<string | null>(null);
  private zoneTouched = signal(false);
  protected zoneText = computed(() => this.zoneDraft() ?? this.appSettings.timeZone());
  protected zoneInvalid = computed(() => {
    const typed = this.zoneDraft()?.trim();
    return this.zoneTouched() && !!typed && canonicalTimeZone(typed) === null;
  });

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

  protected onZoneInput(value: string) {
    this.zoneDraft.set(value);
    const typed = value.trim();
    if (!typed) {
      this.appSettings.setTimeZone('');
      return;
    }
    // Only a zone the browser recognises is saved; half-typed text just waits
    const zone = canonicalTimeZone(typed);
    if (zone) this.appSettings.setTimeZone(zone);
  }

  protected onZoneBlur() {
    this.zoneTouched.set(true);
    const typed = this.zoneDraft()?.trim();
    // A valid (or empty) entry snaps to the saved value; an invalid one stays so the error can be fixed
    if (!typed || canonicalTimeZone(typed)) this.zoneDraft.set(null);
  }

  protected onTimeFormat(value: string | string[] | null) {
    if (value === '12' || value === '24') this.appSettings.setTimeFormat(value);
  }

  private initialSection(): SectionId {
    const f = this.route.snapshot.fragment ?? '';
    return f === 'calendar-accounts' || f.startsWith('connect-wizard=') ? 'calendar' : 'general';
  }
}

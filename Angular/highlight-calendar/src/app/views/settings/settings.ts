import { Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Theme, ThemeService } from '../../services/theme.service';
import { CalendarAccountsPanel } from './calendar-accounts-panel/calendar-accounts-panel';
import { Profiles } from './profiles/profiles';
import { DropDown, DropDownOption, TextInput, Toggle } from '../../base-components';
import { deviceTimeZone, TIME_ZONE_SEARCH_NAMES, timeZoneList } from '../../utils/time-utils';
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
  protected appSettings = inject(AppSettingsService);
  protected readonly nameMax = CALENDAR_NAME_MAX;
  protected readonly nameDefault = DEFAULT_CALENDAR_NAME;

  // First option means "no zone chosen": follow whatever zone the device is set to
  protected readonly zoneOptions: DropDownOption[] = [
    { value: '', label: `This device (${deviceTimeZone()})` },
    ...timeZoneList().map((zone) => ({
      value: zone,
      label: zone.replaceAll('_', ' '),
      keywords: TIME_ZONE_SEARCH_NAMES[zone],
    })),
  ];
  private zoneValues = new Set(this.zoneOptions.map((o) => o.value));
  // A saved zone this browser doesn't list shows as the device option, matching what the clock does
  protected zoneValue = computed(() => {
    const saved = this.appSettings.timeZone();
    return this.zoneValues.has(saved) ? saved : '';
  });
  protected readonly timeFormatOptions: DropDownOption[] = [
    { value: '12', label: '12-hour (3:30 PM)' },
    { value: '24', label: '24-hour (15:30)' },
  ];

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

  protected onZone(value: string | string[] | null) {
    if (typeof value === 'string') this.appSettings.setTimeZone(value);
  }

  protected onTimeFormat(value: string | string[] | null) {
    if (value === '12' || value === '24') this.appSettings.setTimeFormat(value);
  }

  private initialSection(): SectionId {
    const f = this.route.snapshot.fragment ?? '';
    return f === 'calendar-accounts' || f.startsWith('connect-wizard=') ? 'calendar' : 'general';
  }
}

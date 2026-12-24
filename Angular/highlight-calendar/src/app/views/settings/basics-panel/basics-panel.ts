import { Component, computed, inject } from '@angular/core';
import { DropDown, DropDownOption, TextInput } from '../../../base-components';
import { AppSettingsService, CALENDAR_NAME_MAX, DEFAULT_CALENDAR_NAME, ScreenSizeService } from '../../../services';
import { Theme, ThemeService } from '../../../services/theme.service';
import { deviceTimeZone, TIME_ZONE_SEARCH_NAMES, timeZoneList } from '../../../utils/time-utils';

/**
 * The calendar's name, theme, wall screen size, time zone and time format: Settings › General, and the setup
 * wizard's first step.
 */
@Component({
  selector: 'hl-basics-panel',
  imports: [DropDown, TextInput],
  templateUrl: './basics-panel.html',
  styleUrl: './basics-panel.scss',
})
export class BasicsPanel {
  protected readonly themeService = inject(ThemeService);
  protected readonly appSettings = inject(AppSettingsService);
  protected readonly screenSize = inject(ScreenSizeService);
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

  protected themes: { value: Theme; label: string }[] = [
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
    { value: 'indigo', label: 'Indigo' },
  ];

  /** Named for what they're for; the percentages are what a computer's display scaling calls them. */
  private static readonly SCALE_NAMES: Record<number, string> = {
    100: 'Normal (100%)',
    110: 'A little bigger (110%)',
    125: 'Bigger (125%)',
    150: 'Much bigger (150%)',
  };
  protected readonly scaleOptions = computed<DropDownOption[]>(() =>
    (this.screenSize.settings()?.scales ?? []).map((scale) => ({
      value: String(scale),
      label: BasicsPanel.SCALE_NAMES[scale] ?? `${scale}%`,
    })),
  );

  protected onScale(value: string | string[] | null) {
    if (typeof value === 'string' && value) void this.screenSize.setScale(Number(value));
  }

  protected onZone(value: string | string[] | null) {
    if (typeof value === 'string') this.appSettings.setTimeZone(value);
  }

  protected onTimeFormat(value: string | string[] | null) {
    if (value === '12' || value === '24') this.appSettings.setTimeFormat(value);
  }
}

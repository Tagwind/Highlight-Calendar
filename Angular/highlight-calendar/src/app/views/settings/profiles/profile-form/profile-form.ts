import { Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { ColorSwatchesComponent } from '../color-swatches/color-swatches';
import { IconCarouselComponent } from '../icon-carousel/icon-carousel';
import { CalendarLinkSelectComponent, CalendarOption } from '../calendar-link-select/calendar-link-select';
import { DatePicker, DatePickerValue } from '../../../../base-components/date-picker/date-picker';
import { stripTime, parseISO, toISO } from '../../../../utils/date-utils';

export interface ProfileDraft {
  name: string;
  /** Icon name, or null to show the first letter of the name. */
  icon: string | null;
  /** #rrggbb. Also the color of events from the linked calendars. */
  color: string;
  /** YYYY-MM-DD, or null if left blank. */
  birthDate: string | null;
  calendarIds: string[];
}

@Component({
  selector: 'hl-profile-form',
  imports: [ColorSwatchesComponent, IconCarouselComponent, CalendarLinkSelectComponent, DatePicker],
  templateUrl: './profile-form.html',
  styleUrl: './profile-form.scss',
})
export class ProfileFormComponent {
  /** Connected calendars the profile can be linked to. */
  readonly calendars = input<CalendarOption[]>([]);
  /** Optional starting values, so the same form can edit a profile later. */
  readonly initial = input<Partial<ProfileDraft> | null>(null);
  readonly saving = input(false);
  readonly heading = input('New profile');
  readonly submitLabel = input('Save profile');

  readonly saved = output<ProfileDraft>();
  /** Open the connect calendar wizard. */
  readonly linkCalendar = output<void>();

  protected readonly name = signal('');
  protected readonly icon = signal<string | null>(null);
  protected readonly color = signal('#6366f1');
  protected readonly birthDate = signal<string | null>(null);
  protected readonly calendarIds = signal<string[]>([]);
  protected readonly submitted = signal(false);

  protected readonly today = new Date().toISOString().slice(0, 10);
  protected readonly firstLetter = computed(() => this.name().trim().charAt(0).toUpperCase());
  protected readonly nameError = computed(() => this.submitted() && !this.name().trim());

  //The highest birthday a user can have is today so dont allow birthdays in the future.
  protected readonly maxBirthday = stripTime(new Date());

  protected readonly birthday = computed(() => {
    const iso = this.birthDate();
    return iso ? parseISO(iso) : null;
  });

  constructor() {
    effect(() => {
      const i = this.initial();
      if (!i) return;
      untracked(() => {
        this.name.set(i.name ?? '');
        this.icon.set(i.icon ?? null);
        this.color.set(i.color ?? '#6366f1');
        this.birthDate.set(i.birthDate ?? null);
        this.calendarIds.set(i.calendarIds ?? []);
      });
    });
  }

  protected onBirthday(value: DatePickerValue) {
    this.birthDate.set(value instanceof Date ? toISO(value) : null);
  }

  protected onSubmit(event: Event, nameInput: HTMLInputElement) {
    event.preventDefault();
    this.submitted.set(true);
    if (!this.name().trim()) {
      nameInput.focus();
      return;
    }
    this.saved.emit({
      name: this.name().trim(),
      icon: this.icon(),
      color: this.color(),
      birthDate: this.birthDate() || null,
      calendarIds: this.calendarIds(),
    });
  }
}

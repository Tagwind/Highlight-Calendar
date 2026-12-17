import { Component, computed, effect, input, output, signal, untracked } from '@angular/core';
import { ColorSwatchesComponent } from '../color-swatches/color-swatches';
import { IconCarouselComponent } from '../icon-carousel/icon-carousel';
import { CalendarLinkSelectComponent, CalendarOption } from '../calendar-link-select/calendar-link-select';
import { DatePicker, DatePickerValue, Toggle } from '../../../../base-components';
import { stripTime, parseISO, toISO } from '../../../../utils/date-utils';

export interface ProfileDraft {
  name: string;
  /** Icon name, or null to show the first letter of the name. */
  icon: string | null;
  /** #rrggbb. Also the color of events from the linked calendars. */
  color: string;
  /** YYYY-MM-DD, or null if left blank. */
  birthDate: string | null;
  /** A profile for several people (a family), which can also use the calendars of other profiles. */
  multiple: boolean;
  /** Calendars linked to the profile. For a multiple-user profile that includes other profiles' calendars. */
  calendarIds: string[];
  /** Linked calendars ticked automatically when the profile is chosen in the event form. */
  primaryCalendarIds: string[];
}

@Component({
  selector: 'hl-profile-form',
  imports: [ColorSwatchesComponent, IconCarouselComponent, CalendarLinkSelectComponent, DatePicker, Toggle],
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
  protected readonly multiple = signal(false);
  protected readonly calendarIds = signal<string[]>([]);
  protected readonly primaryIds = signal<string[]>([]);
  protected readonly submitted = signal(false);

  /** Calendars linked to other profiles are only offered to a multiple-user profile. */
  protected readonly offered = computed(() =>
    this.multiple() ? this.calendars() : this.calendars().filter((c) => !c.assignedTo),
  );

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
        this.multiple.set(i.multiple ?? false);
        this.calendarIds.set(i.calendarIds ?? []);
        this.primaryIds.set(i.primaryCalendarIds ?? []);
      });
    });
  }

  protected onMultiple(on: boolean) {
    this.multiple.set(on);
    if (on) return;
    // Switched off: the calendars of other profiles are no longer offered, so they are no longer chosen
    const hidden = new Set(
      this.calendars()
        .filter((c) => c.assignedTo)
        .map((c) => c.id),
    );
    this.calendarIds.update((ids) => ids.filter((id) => !hidden.has(id)));
    this.primaryIds.update((ids) => ids.filter((id) => !hidden.has(id)));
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
      // A multiple-user profile has no birthday, so one entered before switching it on is not saved
      birthDate: this.multiple() ? null : this.birthDate() || null,
      multiple: this.multiple(),
      calendarIds: this.calendarIds(),
      primaryCalendarIds: this.primaryIds().filter((id) => this.calendarIds().includes(id)),
    });
  }
}

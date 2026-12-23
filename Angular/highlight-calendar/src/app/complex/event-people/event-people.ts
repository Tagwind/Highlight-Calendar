import { Component, computed, inject, input } from '@angular/core';
import { Icon } from '../../icon';
import { CalendarEvent } from '../../models/calendar-event';
import { Profile } from '../../models/profile';
import { ProfileService } from '../../services/profile.service';

/** Avatars before the rest become "+N". */
const MAX_FACES = 3;

/**
 * Who an event is for, as their avatars in a row: each person's icon, or the first letter of their name, in their
 * color. They're the people it was made for, else the profile its calendar is linked to; nothing for an event on a
 * calendar nobody is linked to. Sized from the text around it (em), so it fits a chip and grows with it.
 */
@Component({
  selector: 'hl-event-people',
  imports: [Icon],
  templateUrl: './event-people.html',
  styleUrl: './event-people.scss',
})
export class EventPeople {
  readonly event = input.required<CalendarEvent>();
  /** The size of a profile's icon, in px: about the chip's text size. */
  readonly iconPx = input(11);

  private readonly profiles = inject(ProfileService);
  private readonly byId = computed(() => new Map(this.profiles.profiles.value().map((p) => [p.id, p])));

  protected readonly people = computed(() => {
    const ev = this.event();
    const ids = ev.profile_ids?.length ? ev.profile_ids : ev.profile_id != null ? [ev.profile_id] : [];
    return ids.map((id) => this.byId().get(id)).filter((p): p is Profile => !!p);
  });
  protected readonly faces = computed(() =>
    this.people()
      .slice(0, MAX_FACES)
      .map((p) => ({ id: p.id, color: p.color, icon: p.icon, letter: p.name.trim().charAt(0).toUpperCase() })),
  );
  protected readonly more = computed(() => this.people().length - this.faces().length);
  protected readonly names = computed(() =>
    this.people()
      .map((p) => p.name)
      .join(', '),
  );
}

import { Component, computed, inject, resource, signal } from '@angular/core';
import { Button, Dialog, AvatarComponent } from '../../../base-components';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { Profile } from '../../../models/profile';
import { ProfileService } from '../../../services/profile.service';
import { ProfileDraft, ProfileFormComponent } from './profile-form/profile-form';
import { CalendarOption } from './calendar-link-select/calendar-link-select';
import { ConfirmService } from '../../../services/confirm.service';
import { ApiClient } from '../../../services/api-client';

interface SyncedCalendar {
  id: number;
  calendar_id: string;
  summary?: string;
  sync_enabled: boolean | number;
}
interface Account {
  id: number;
  email: string;
  calendars: SyncedCalendar[];
}

@Component({
  selector: 'hl-profiles',
  imports: [Button, Dialog, AvatarComponent, Icon, ConnectCalendarWizard, ProfileFormComponent],
  templateUrl: './profiles.html',
  styleUrl: './profiles.scss',
})
export class Profiles {
  protected profileService = inject(ProfileService);
  protected confirmService = inject(ConfirmService);
  private api = inject(ApiClient);

  protected dialogOpen = signal(false);
  protected wizardOpen = signal(false);
  protected saving = signal(false);
  protected saveError = signal<string | null>(null);
  protected listError = signal<string | null>(null);

  /** The profile being edited, or null when the dialog is creating a new one. */
  protected editing = signal<Profile | null>(null);

  // Connected calendars the profile can be linked to
  private accounts = resource({
    loader: ({ abortSignal }) => this.api.get<Account[]>('/api/calendar-accounts', { signal: abortSignal }),
    defaultValue: [],
  });

  /** Which other profile each calendar is linked to (not the one being edited), by calendar row id. */
  private owners = computed(() => {
    const editingId = this.editing()?.id;
    const owners = new Map<number, string>();
    for (const p of this.profileService.profiles.value()) {
      if (p.id !== editingId) for (const id of p.calendar_ids) owners.set(id, p.name);
    }
    return owners;
  });

  // The form works with string ids; the API uses the numeric row ids (converted in save())
  protected calendarOptions = computed<CalendarOption[]>(() =>
    this.accounts.value().flatMap((account) =>
      account.calendars
        .filter((c) => c.sync_enabled)
        .map((c) => ({
          id: String(c.id),
          name: c.summary || c.calendar_id,
          account: account.email,
          assignedTo: this.owners().get(c.id),
        })),
    ),
  );

  /** Starting values for the form: the profile being edited, or nothing for a new one. */
  protected initialDraft = computed<Partial<ProfileDraft> | null>(() => {
    const p = this.editing();
    return (
      p && {
        name: p.name,
        icon: p.icon,
        color: p.color,
        birthDate: p.birth_date,
        multiple: p.is_multiple,
        calendarIds: [...p.calendar_ids, ...p.shared_calendar_ids].map(String),
        primaryCalendarIds: p.primary_calendar_ids.map(String),
      }
    );
  });

  protected openCreate() {
    this.editing.set(null);
    this.saveError.set(null);
    this.dialogOpen.set(true);
  }

  protected openEdit(profile: Profile) {
    this.editing.set(profile);
    this.saveError.set(null);
    this.dialogOpen.set(true);
  }

  protected async save(draft: ProfileDraft) {
    this.saving.set(true);
    this.saveError.set(null);
    // A multiple-user profile shares the calendars that belong to other profiles; the rest become its own
    const owners = this.owners();
    const ids = draft.calendarIds.map(Number);
    const shared = draft.multiple ? ids.filter((id) => owners.has(id)) : [];
    const fields = {
      name: draft.name,
      icon: draft.icon,
      color: draft.color,
      birth_date: draft.birthDate,
      is_multiple: draft.multiple,
      calendar_ids: ids.filter((id) => !shared.includes(id)),
      shared_calendar_ids: shared,
      primary_calendar_ids: draft.primaryCalendarIds.map(Number),
    };
    try {
      const editing = this.editing();
      if (editing) await this.profileService.update(editing.id, fields);
      else await this.profileService.create(fields);
      this.dialogOpen.set(false);
    } catch (err) {
      this.saveError.set(err instanceof Error ? err.message : 'Couldn’t save the profile.');
    } finally {
      this.saving.set(false);
    }
  }

  /** Deletes the profile. Its calendars are unlinked (not deleted) and go back to their own color. */
  protected async remove(profile: Profile) {
    const confirmed = await this.confirmService.ask({
      title: 'Delete profile?',
      message: `“${profile.name}” will be deleted. Its linked calendars are unlinked, and their events go back to the calendar’s own color.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!confirmed) return;
    this.listError.set(null);
    try {
      await this.profileService.remove(profile.id);
    } catch (err) {
      this.listError.set(err instanceof Error ? err.message : 'Couldn’t delete the profile.');
    }
  }

  protected onWizardFinished() {
    this.wizardOpen.set(false);
    this.accounts.reload(); // pick up newly linked calendars
  }

  protected firstLetter(name: string) {
    return name.trim().charAt(0).toUpperCase();
  }
}

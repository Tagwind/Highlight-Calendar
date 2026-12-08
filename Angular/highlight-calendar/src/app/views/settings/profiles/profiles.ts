import { Component, computed, inject, resource, signal } from '@angular/core';
import { Button } from '../../../base-components/button/button';
import { Dialog } from '../../../base-components/dialog/dialog';
import { AvatarComponent } from '../../../base-components/avatar/avatar';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { Profile } from '../../../models/profile';
import { ProfileService } from '../../../services/profile.service';
import { ProfileDraft, ProfileFormComponent } from './profile-form/profile-form';
import { CalendarOption } from './calendar-link-select/calendar-link-select';
import { ConfirmService } from '../../../services/confirm.service';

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

  protected dialogOpen = signal(false);
  protected wizardOpen = signal(false);
  protected saving = signal(false);
  protected saveError = signal<string | null>(null);
  protected listError = signal<string | null>(null);

  /** The profile being edited, or null when the dialog is creating a new one. */
  protected editing = signal<Profile | null>(null);

  // Connected calendars the profile can be linked to
  private accounts = resource({
    loader: async ({ abortSignal }): Promise<Account[]> => {
      const res = await fetch('/api/calendar-accounts', { signal: abortSignal });
      if (!res.ok) throw new Error(`Couldn't load calendars (${res.status})`);
      return res.json();
    },
    defaultValue: [],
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
        calendarIds: p.calendar_ids.map(String),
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
    const fields = {
      name: draft.name,
      icon: draft.icon,
      color: draft.color,
      birth_date: draft.birthDate,
      calendar_ids: draft.calendarIds.map(Number),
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

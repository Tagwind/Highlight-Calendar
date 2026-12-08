import { Component, computed, inject, resource, signal } from '@angular/core';
import { Button } from '../../../base-components/button/button';
import { Dialog } from '../../../base-components/dialog/dialog';
import { AvatarComponent } from '../../../base-components/avatar/avatar';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { ProfileService } from '../../../services/profile.service';
import { ProfileDraft, ProfileFormComponent } from './profile-form/profile-form';
import { CalendarOption } from './calendar-link-select/calendar-link-select';

interface SyncedCalendar { id: number; calendar_id: string; summary?: string; sync_enabled: boolean | number; }
interface Account { id: number; email: string; calendars: SyncedCalendar[]; }

@Component({
  selector: 'hl-profiles',
  imports: [Button, Dialog, AvatarComponent, ConnectCalendarWizard, ProfileFormComponent],
  templateUrl: './profiles.html',
  styleUrl: './profiles.scss',
})
export class Profiles {
  protected profileService = inject(ProfileService);

  protected dialogOpen = signal(false);
  protected wizardOpen = signal(false);
  protected saving = signal(false);
  protected saveError = signal<string | null>(null);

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
    this.accounts.value().flatMap(account =>
      account.calendars
        .filter(c => c.sync_enabled)
        .map(c => ({ id: String(c.id), name: c.summary || c.calendar_id, account: account.email }))));

  protected openDialog() {
    this.saveError.set(null);
    this.dialogOpen.set(true);
  }

  protected async save(draft: ProfileDraft) {
    this.saving.set(true);
    this.saveError.set(null);
    try {
      await this.profileService.create({
        name: draft.name,
        icon: draft.icon,
        color: draft.color,
        birth_date: draft.birthDate,
        calendar_ids: draft.calendarIds.map(Number),
      });
      this.dialogOpen.set(false);
    } catch (err) {
      this.saveError.set(err instanceof Error ? err.message : 'Couldn’t save the profile.');
    } finally {
      this.saving.set(false);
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
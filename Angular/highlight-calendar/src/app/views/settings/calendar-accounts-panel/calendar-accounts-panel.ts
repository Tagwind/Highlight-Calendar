import { Component, inject, resource, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Button } from '../../../base-components/button/button';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';

interface SyncedCalendar { id: number; calendar_id: string; summary?: string; color?: string; sync_enabled: boolean | number; }
interface Account { id: number; provider: string; email: string; calendars: SyncedCalendar[]; }

const PROVIDER_LABELS: Record<string, string> = { google: 'Google Calendar' };

@Component({
  selector: 'hl-calendar-accounts-panel',
  imports: [Button, Icon, ConnectCalendarWizard],
  templateUrl: './calendar-accounts-panel.html',
  styleUrl: './calendar-accounts-panel.scss',
})
export class CalendarAccountsPanel {
  protected syncing = signal(false);
  protected syncResult = signal<string | null>(null);

  protected async syncNow() {
    this.syncing.set(true);
    this.syncResult.set(null);
    try {
      const res = await fetch('/api/calendar/sync', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { imported, errors } = (await res.json()) as { imported: number; errors: string[] };
      this.syncResult.set(errors.length
        ? `Synced ${imported} events, with ${errors.length} error(s): ${errors.join('; ')}`
        : `Synced ${imported} events.`);
    } catch (err) {
      console.error('Sync failed:', err);
      this.syncResult.set('Sync failed. Check the Flask log.');
    } finally {
      this.syncing.set(false);
    }
  }

  // Returning from Google's OAuth redirect? Open the wizard straight away
  protected wizardOpen = signal(
    inject(ActivatedRoute).snapshot.fragment?.startsWith('connect-wizard=') ?? false);

  protected autoSync = signal(true);

  protected accounts = resource({
    loader: async (): Promise<Account[]> => {
      const res = await fetch('/api/calendar-accounts');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
  });

  protected onWizardFinished() {
    this.wizardOpen.set(false);
    this.accounts.reload();
  }

  constructor() { this.loadAutoSync(); }

  protected providerLabel(provider: string) { return PROVIDER_LABELS[provider] ?? provider; }

  private async loadAutoSync() {
    try {
      const res = await fetch('/api/settings/auto-sync');
      this.autoSync.set((await res.json()).enabled);
    } catch (err) {
      console.error('Failed to load auto-sync setting:', err); // default stays on, like the original
    }
  }

  protected async onAutoSyncChange(box: HTMLInputElement) {
    const previous = !box.checked;
    try {
      const res = await fetch('/api/settings/auto-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: box.checked }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.autoSync.set(box.checked);
    } catch (err) {
      console.error('Failed to update auto-sync setting:', err);
      box.checked = previous; // revert the UI if the save failed
    }
  }

  protected async toggleCalendar(cal: SyncedCalendar) {
    await fetch(`/api/synced-calendars/${cal.id}/toggle`, { method: 'POST' });
    this.accounts.reload();
  }

  protected async disconnect(account: Account) {
    if (!confirm('Disconnect this account? Its events will stop syncing.')) return;
    await fetch(`/api/calendar-accounts/${account.id}`, { method: 'DELETE' });
    this.accounts.reload();
  }
}
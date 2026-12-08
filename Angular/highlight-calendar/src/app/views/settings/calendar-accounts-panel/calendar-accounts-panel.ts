import { Component, inject, resource, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Button } from '../../../base-components/button/button';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { Checkbox } from '../../../base-components/checkbox/checkbox';
import { ConfirmService } from '../../../services/confirm.service';

interface SyncedCalendar {
  id: number;
  calendar_id: string;
  summary?: string;
  color?: string;
  sync_enabled: boolean | number;
}
interface Account {
  id: number;
  provider: string;
  email: string;
  calendars: SyncedCalendar[];
}

const PROVIDER_LABELS: Record<string, string> = { google: 'Google Calendar' };

@Component({
  selector: 'hl-calendar-accounts-panel',
  imports: [Button, Icon, ConnectCalendarWizard, Checkbox],
  templateUrl: './calendar-accounts-panel.html',
  styleUrl: './calendar-accounts-panel.scss',
})
export class CalendarAccountsPanel {
  protected confirmService = inject(ConfirmService);
  protected syncing = signal<number | 'all' | null>(null); // account id, 'all', or null when idle
  protected syncResult = signal<string | null>(null);

  protected async sync(account?: Account) {
    this.syncing.set(account?.id ?? 'all');
    this.syncResult.set(null);
    const what = account ? account.email : 'all calendars';
    try {
      const url = account ? `/api/calendar/sync?account_id=${account.id}` : '/api/calendar/sync';
      const res = await fetch(url, { method: 'POST' });
      const { imported, errors } = (await res.json()) as { imported: number; errors: string[] };
      this.syncResult.set(
        errors.length
          ? `${what}: ${imported} events synced, ${errors.length} error(s): ${errors.join('; ')}`
          : `${what}: ${imported} events synced.`,
      );
    } catch (err) {
      console.error('Sync failed:', err);
      this.syncResult.set(`Couldn't sync ${what}. Check the Flask log.`);
    } finally {
      this.syncing.set(null);
    }
  }

  // Returning from Google's OAuth redirect? Open the wizard straight away
  protected wizardOpen = signal(
    inject(ActivatedRoute).snapshot.fragment?.startsWith('connect-wizard=') ?? false,
  );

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

  constructor() {
    this.loadAutoSync();
  }

  protected providerLabel(provider: string) {
    return PROVIDER_LABELS[provider] ?? provider;
  }

  private async loadAutoSync() {
    try {
      const res = await fetch('/api/settings/auto-sync');
      this.autoSync.set((await res.json()).enabled);
    } catch (err) {
      console.error('Failed to load auto-sync setting:', err); // default stays on, like the original
    }
  }

  protected async onAutoSyncChange(enabled: boolean) {
    this.autoSync.set(enabled); // optimistic
    try {
      const res = await fetch('/api/settings/auto-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Failed to update auto-sync setting:', err);
      this.autoSync.set(!enabled); // revert if the save failed
    }
  }

  protected async toggleCalendar(cal: SyncedCalendar, account: Account, enabled: boolean) {
    await fetch(`/api/synced-calendars/${cal.id}/toggle`, { method: 'POST' });
    this.accounts.reload();
    if (enabled) this.sync(account);
  }

  protected async disconnect(account: Account) {
    const confirmed = await this.confirmService.ask({
      title: 'Disconnect account?',
      message: `Disconnect ${account.email}? Its events will stop syncing.`,
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!confirmed) return;
    await fetch(`/api/calendar-accounts/${account.id}`, { method: 'DELETE' });
    this.accounts.reload();
  }
}

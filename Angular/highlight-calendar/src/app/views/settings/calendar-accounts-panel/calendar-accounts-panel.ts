import { Component, inject, resource, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Button, Checkbox } from '../../../base-components';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { ApiClient } from '../../../services/api-client';
import { ConfirmService } from '../../../services/confirm.service';
import { ErrorReporter } from '../../../services/error-reporter.service';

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
  private api = inject(ApiClient);
  private reporter = inject(ErrorReporter);
  protected syncing = signal<number | 'all' | null>(null); // account id, 'all', or null when idle
  protected syncResult = signal<string | null>(null);

  protected async sync(account?: Account) {
    this.syncing.set(account?.id ?? 'all');
    this.syncResult.set(null);
    const what = account ? account.email : 'all calendars';
    try {
      const url = account ? `/api/calendar/sync?account_id=${account.id}` : '/api/calendar/sync';
      const { imported, errors = [] } = await this.api.send<{ imported: number; errors?: string[] }>('POST', url);
      this.syncResult.set(
        errors.length
          ? `${what}: ${imported} events synced, ${errors.length} error(s): ${errors.join('; ')}`
          : `${what}: ${imported} events synced.`,
      );
    } catch (err) {
      this.syncResult.set(`Couldn't sync ${what}: ${err instanceof Error ? err.message : err}`);
    } finally {
      this.syncing.set(null);
    }
  }

  // Returning from Google's OAuth redirect? Open the wizard straight away
  protected wizardOpen = signal(inject(ActivatedRoute).snapshot.fragment?.startsWith('connect-wizard=') ?? false);

  protected autoSync = signal(true);

  protected accounts = resource({
    loader: ({ abortSignal }) => this.api.get<Account[]>('/api/calendar-accounts', { signal: abortSignal }),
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
      this.autoSync.set((await this.api.get<{ enabled: boolean }>('/api/settings/auto-sync')).enabled);
    } catch {
      // default stays on, like the original; ApiClient has told the user if the server is down
    }
  }

  protected async onAutoSyncChange(enabled: boolean) {
    this.autoSync.set(enabled); // optimistic
    try {
      await this.api.send('POST', '/api/settings/auto-sync', { enabled });
    } catch (err) {
      this.autoSync.set(!enabled); // revert if the save failed
      this.reporter.report("Couldn't change auto-sync", err);
    }
  }

  /** Switching a calendar off pauses it: its events are hidden and kept, and come back when it is switched on. */
  protected async toggleCalendar(cal: SyncedCalendar, account: Account, enabled: boolean) {
    try {
      // Sets the state shown on the checkbox, rather than flipping whatever the server has (a stale screen or a
      // double tap would otherwise switch it the wrong way)
      await this.api.send('POST', `/api/synced-calendars/${cal.id}/set`, { enabled });
    } catch (err) {
      this.reporter.report(`Couldn't switch ${cal.summary || 'the calendar'} ${enabled ? 'on' : 'off'}`, err);
      this.accounts.reload(); // puts the checkbox back to what is saved
      return;
    }
    this.accounts.reload();
    if (enabled) this.sync(account);
  }

  protected async disconnect(account: Account) {
    const confirmed = await this.confirmService.ask({
      title: 'Disconnect account?',
      message:
        `Disconnect ${account.email}? Its events will be removed from this calendar (they stay in ` +
        `${this.providerLabel(account.provider)}). Changes not sent yet are lost.`,
      confirmLabel: 'Disconnect',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await this.api.send('DELETE', `/api/calendar-accounts/${account.id}`);
    } catch (err) {
      this.reporter.report(`Couldn't disconnect ${account.email}`, err);
    }
    this.accounts.reload();
  }
}

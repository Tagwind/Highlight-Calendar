import { Component, computed, inject, resource, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Button, Checkbox } from '../../../base-components';
import { Icon } from '../../../icon';
import { ConnectCalendarWizard } from '../../../complex/wizards/connect-calendar-wizard/connect-calendar-wizard';
import { GoogleSetupWizard } from '../../../complex/wizards/google-setup-wizard/google-setup-wizard';
import { ApiClient } from '../../../services/api-client';
import { LiveUpdatesService } from '../../../services/live-updates.service';
import { ConfirmService } from '../../../services/confirm.service';
import { ErrorReporter } from '../../../services/error-reporter.service';
import { AppSettingsService } from '../../../services/app-settings.service';
import { CalendarAccount as Account, CalendarProviderInfo, GoogleSetupStatus, SyncedCalendar } from '../../../models';
import { timeFormatter } from '../../../utils/time-utils';

@Component({
  selector: 'hl-calendar-accounts-panel',
  imports: [Button, Icon, ConnectCalendarWizard, GoogleSetupWizard, Checkbox],
  templateUrl: './calendar-accounts-panel.html',
  styleUrl: './calendar-accounts-panel.scss',
})
export class CalendarAccountsPanel {
  protected confirmService = inject(ConfirmService);
  private api = inject(ApiClient);
  private reporter = inject(ErrorReporter);
  private settings = inject(AppSettingsService);
  private clock = computed(() => timeFormatter(this.settings.effectiveTimeZone(), this.settings.timeFormat()));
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
      this.accounts.reload(); // status, last synced and calendars found since
    }
  }

  // Returning from Google's OAuth redirect? Open the wizard straight away
  protected wizardOpen = signal(inject(ActivatedRoute).snapshot.fragment?.startsWith('connect-wizard=') ?? false);

  protected autoSync = signal(true);

  protected accounts = resource({
    loader: ({ abortSignal }) => this.api.get<Account[]>('/api/calendar-accounts', { signal: abortSignal }),
  });

  /** The calendar services this server offers, and whether each can sign in from this browser. */
  protected providers = resource({
    loader: ({ abortSignal }) =>
      this.api.get<CalendarProviderInfo[]>('/api/calendar-accounts/providers', { signal: abortSignal }),
  });

  /** Whether Google Calendar has its Google Cloud key here; before it does, the panel offers to set it up. */
  protected googleSetup = resource({
    loader: ({ abortSignal }) =>
      this.api.get<GoogleSetupStatus>('/api/calendar-accounts/google/setup', { signal: abortSignal }),
  });

  protected googleSetupOpen = signal(false);

  /** The key is in: Google is offered now. On the wall display, the account can be connected straight away. */
  protected onGoogleSetUp(connectNow: boolean) {
    this.googleSetupOpen.set(false);
    this.googleSetup.reload();
    this.providers.reload();
    if (connectNow) this.openWizard();
  }

  /** The services that can be connected from this browser: the "Connect a calendar" button opens these. */
  protected readonly connectable = computed(() =>
    this.providers.hasValue() ? this.providers.value().filter((p) => p.connects_here !== false) : [],
  );

  /** "Google Calendar": the services that have to be connected on the wall display instead; '' for none. */
  protected readonly onWallDisplayOnly = computed(() =>
    this.providers.hasValue()
      ? this.providers
          .value()
          .filter((p) => p.connects_here === false)
          .map((p) => p.label)
          .join(' and ')
      : '',
  );

  /** False when an account's sign-in can't be redone from this browser (see connects_here). */
  protected canReconnectHere(account: Account): boolean {
    if (!this.providers.hasValue()) return true;
    return this.providers.value().find((p) => p.key === account.provider)?.connects_here !== false;
  }

  protected onWizardFinished() {
    this.wizardOpen.set(false);
    this.reconnectProvider.set(null);
    this.accounts.reload();
  }

  constructor() {
    this.loadAutoSync();
    // Each sync changes the status and last-synced time; accounts can be connected or removed on another screen
    inject(LiveUpdatesService).on(['calendar_accounts'], () => this.accounts.reload());
  }

  protected providerLabel(account: Account) {
    return account.provider_label || account.provider;
  }

  /** "Last synced 3:05 PM", with the date when it wasn't today; null before the first sync. */
  protected lastSynced(account: Account): string | null {
    if (!account.last_sync_at) return null;
    const at = new Date(account.last_sync_at.replace(' ', 'T') + 'Z');
    if (Number.isNaN(at.getTime())) return null;
    const time = this.clock().format(at);
    const day = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeZone: this.settings.effectiveTimeZone(),
    });
    return day.format(at) === day.format(new Date()) ? time : `${day.format(at)} ${time}`;
  }

  /** The provider of the account being reconnected through the wizard's form (auth_type 'form'). */
  protected reconnectProvider = signal<string | null>(null);

  /** Signs in to the provider again. The sync direction is left as it is. */
  protected reconnect(account: Account) {
    if (account.auth_type === 'form') {
      this.reconnectProvider.set(account.provider);
      this.wizardOpen.set(true);
      return;
    }
    window.location.href = `/auth/${account.provider}/login`;
  }

  protected openWizard() {
    this.reconnectProvider.set(null);
    this.wizardOpen.set(true);
  }

  /** Removes a calendar that is gone at the provider, with the events kept for it. */
  protected async removeMissing(cal: SyncedCalendar) {
    const name = cal.summary || cal.calendar_id;
    const confirmed = await this.confirmService.ask({
      title: 'Remove calendar?',
      message: `${name} is no longer in the account. Remove it and its events from this calendar?`,
      confirmLabel: 'Remove',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await this.api.send('DELETE', `/api/synced-calendars/${cal.id}`);
    } catch (err) {
      this.reporter.report(`Couldn't remove ${name}`, err);
    }
    this.accounts.reload();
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
    const pending = account.pending_changes ?? 0;
    const confirmed = await this.confirmService.ask({
      title: 'Disconnect account?',
      message:
        `Disconnect ${account.email}? Its events will be removed from this calendar (they stay in ` +
        `${this.providerLabel(account)}).` +
        (pending
          ? `\n\n${pending === 1 ? '1 change' : `${pending} changes`} made here haven't been sent yet and will be lost.`
          : ''),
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

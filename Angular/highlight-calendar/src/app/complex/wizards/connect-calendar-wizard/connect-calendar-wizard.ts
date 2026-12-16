import { AfterViewInit, Component, computed, inject, output, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Button, Dialog, Checkbox } from '../../../base-components';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';
import { ApiClient } from '../../../services/api-client';
import { ErrorReporter } from '../../../services/error-reporter.service';

const STORAGE_KEY = 'hl-connect-wizard-state';
const PROVIDERS = [
  { key: 'google', label: 'Google Calendar', icon: 'google' },
  // { key: 'outlook', label: 'Outlook Calendar', icon: 'outlook' }, // when implemented
];

interface PickerCalendar {
  id: number;
  name: string;
  enabled: boolean;
}

@Component({
  selector: 'hl-connect-calendar-wizard',
  imports: [Dialog, Wizard, WizardStep, Button, Checkbox],
  templateUrl: './connect-calendar-wizard.html',
  styleUrl: './connect-calendar-wizard.scss',
})
export class ConnectCalendarWizard implements AfterViewInit {
  closed = output<void>();
  finished = output<void>();

  protected providers = PROVIDERS;
  protected provider = signal<string | null>(null);
  protected direction = signal<'pull' | 'two_way'>('pull');
  protected shake = signal(false);
  protected calendars = signal<PickerCalendar[]>([]);
  protected allChecked = computed(() => this.calendars().length > 0 && this.calendars().every((c) => c.enabled));

  private wizard = viewChild.required(Wizard);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private api = inject(ApiClient);
  private reporter = inject(ErrorReporter);
  private accountId: string | null = null;

  protected someChecked = computed(() => !this.allChecked() && this.calendars().some((c) => c.enabled));

  // Step 1 guard: a provider must be picked
  protected requireProvider = () => {
    if (this.provider()) return true;
    this.shake.set(true);
    setTimeout(() => this.shake.set(false), 400);
    return false;
  };

  // Step 2 guard: never advances; saves the choice and goes to Google instead
  protected startOAuth = () => {
    const provider = this.provider();
    const direction = this.direction();
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ provider, syncDirection: direction }));
    window.location.href = `/auth/${provider}/login?sync_direction=${direction}`;
    return false;
  };

  // Returning from OAuth: the fragment looks like
  // connect-wizard=pick-calendars&account_id=3
  async ngAfterViewInit() {
    const params = new URLSearchParams(this.route.snapshot.fragment ?? '');
    const accountId = params.get('account_id');
    if (params.get('connect-wizard') !== 'pick-calendars' || !accountId) return;

    // Clear the fragment so a refresh doesn't reopen this
    this.router.navigate([], { relativeTo: this.route, replaceUrl: true });

    this.accountId = accountId;
    await this.loadCalendarsForPicking(accountId);
    this.wizard().goTo('pick-calendars');
  }

  private async loadCalendarsForPicking(accountId: string) {
    let accounts: {
      id: number;
      calendars: {
        id: number;
        calendar_id: string;
        summary?: string;
        sync_enabled: boolean | number;
        remote_missing?: boolean | number;
      }[];
    }[];
    try {
      accounts = await this.api.get('/api/calendar-accounts');
    } catch (err) {
      this.reporter.report("Couldn't load the account's calendars", err);
      return;
    }
    const account = accounts.find((a) => String(a.id) === accountId);
    if (!account) return;
    // Calendars come in switched off. On a first connect (none synced yet) every one starts ticked, as before;
    // on a reconnect the ticks show what is synced now
    const available = account.calendars.filter((c) => !c.remote_missing);
    const firstConnect = !available.some((c) => c.sync_enabled);
    this.calendars.set(
      available.map((c) => ({
        id: c.id,
        name: c.summary || c.calendar_id,
        enabled: firstConnect || !!c.sync_enabled,
      })),
    );
  }

  protected setAll(checked: boolean) {
    this.calendars.update((list) => list.map((c) => ({ ...c, enabled: checked })));
  }

  protected setOne(id: number, checked: boolean) {
    this.calendars.update((list) => list.map((c) => (c.id === id ? { ...c, enabled: checked } : c)));
  }

  protected async finish() {
    const keep = this.calendars()
      .filter((c) => c.enabled)
      .map((c) => c.id);
    if (this.accountId) {
      try {
        await this.api.send('POST', `/api/calendar-accounts/${this.accountId}/calendars/select`, { keep });
      } catch (err) {
        // Stay on this step so Finish can be tried again
        this.reporter.report("Couldn't save which calendars to sync", err);
        return;
      }
      // pull the chosen calendars' events right away (just this account)
      this.api.send('POST', `/api/calendar/sync?account_id=${this.accountId}`).catch(() => {
        // Fire-and-forget: the next scheduled sync retries. ApiClient has shown it if the server is down.
      });
    }
    sessionStorage.removeItem(STORAGE_KEY);
    this.finished.emit();
  }
}

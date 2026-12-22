import {
  AfterViewInit,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Button, Dialog, Checkbox, TextInput } from '../../../base-components';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';
import { ApiClient, ApiError } from '../../../services/api-client';
import { ErrorReporter } from '../../../services/error-reporter.service';
import { CalendarProviderInfo } from '../../../models';

const STORAGE_KEY = 'hl-connect-wizard-state';
/** How often the wizard asks whether a sign-in in the other tab has come back, and for how long. */
const POLL_MS = 2000;
const WAIT_LIMIT_MS = 15 * 60_000;

/** A sign-in opened in another tab, from a phone or a computer (see connect_via): the wizard waits for it. */
interface Waiting {
  via: 'forward' | 'paste';
  /** Google's sign-in page, to open again if the tab didn't open. */
  url: string;
  signIn: string;
}

interface StartedSignIn {
  url: string;
  via: 'here' | 'forward' | 'paste';
  sign_in: string;
}

interface PickerCalendar {
  id: number;
  name: string;
  enabled: boolean;
  /** Already synced through this other account, so it can't be picked here. */
  syncedVia: string | null;
}

@Component({
  selector: 'hl-connect-calendar-wizard',
  imports: [Dialog, Wizard, WizardStep, Button, Checkbox, TextInput],
  templateUrl: './connect-calendar-wizard.html',
  styleUrl: './connect-calendar-wizard.scss',
})
export class ConnectCalendarWizard implements AfterViewInit {
  /** Reconnecting an account that signs in with a form: starts at its form, with the provider already chosen. */
  reconnectProvider = input<string | null>(null);
  closed = output<void>();
  finished = output<void>();

  /** The providers this server can connect (GET /api/calendar-accounts/providers). */
  protected providers = signal<CalendarProviderInfo[]>([]);
  protected provider = signal<string | null>(null);
  protected selected = computed(() => this.providers().find((p) => p.key === this.provider()) ?? null);
  protected fieldValues = signal<Record<string, string>>({});
  protected formError = signal<string | null>(null);
  protected connecting = signal(false);
  protected direction = signal<'pull' | 'two_way'>('pull');
  protected shake = signal(false);
  protected calendars = signal<PickerCalendar[]>([]);
  /** The calendars that can be picked: not those already synced through another account. */
  private pickable = computed(() => this.calendars().filter((c) => !c.syncedVia));
  protected allChecked = computed(() => this.pickable().length > 0 && this.pickable().every((c) => c.enabled));

  private wizard = viewChild.required(Wizard);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private api = inject(ApiClient);
  private reporter = inject(ErrorReporter);
  private accountId: string | null = null;

  protected someChecked = computed(() => !this.allChecked() && this.pickable().some((c) => c.enabled));

  /** A sign-in waiting in another tab, and the address pasted from it (when it can't come back by itself). */
  protected waiting = signal<Waiting | null>(null);
  protected pasted = signal('');
  protected pasteError = signal<string | null>(null);
  private pollTimer: ReturnType<typeof setInterval> | undefined;

  constructor() {
    this.loadProviders();
    inject(DestroyRef).onDestroy(() => clearInterval(this.pollTimer));
  }

  private async loadProviders() {
    try {
      // Ones that can't sign in from this browser aren't offered (the panel says where to connect them)
      const all = await this.api.get<CalendarProviderInfo[]>('/api/calendar-accounts/providers');
      this.providers.set(all.filter((p) => p.connects_here !== false));
    } catch (err) {
      this.reporter.report("Couldn't load the calendar services to connect", err);
      return;
    }
    const again = this.reconnectProvider();
    if (again && this.providers().some((p) => p.key === again)) {
      this.provider.set(again);
      this.wizard().goTo('sync-options');
    }
  }

  protected pickProvider(key: string) {
    this.provider.set(key);
    this.fieldValues.set({});
    this.formError.set(null);
    // A read-only provider can only be synced one way
    if (!this.providers().find((p) => p.key === key)?.supports_write) this.direction.set('pull');
  }

  protected setField(name: string, value: string) {
    this.fieldValues.update((values) => ({ ...values, [name]: value }));
  }

  // Step 1 guard: a provider must be picked
  protected requireProvider = () => {
    if (this.provider()) return true;
    this.shake.set(true);
    setTimeout(() => this.shake.set(false), 400);
    return false;
  };

  // Step 2 guard: never advances by itself. An OAuth provider: save the choice and go to its sign-in page.
  // A form provider: send the form, then go on to the calendars when it is accepted.
  protected signIn = () => {
    const provider = this.selected();
    if (!provider) return false;
    if (provider.auth_type === 'form') {
      this.connectWithForm(provider);
      return false;
    }
    if (this.waiting()) {
      // Next while waiting: finish with the pasted address, if there is one
      if (this.pasted().trim()) void this.finishPasted();
      return false;
    }
    if (provider.connect_via === 'forward' || provider.connect_via === 'paste') {
      void this.signInElsewhere(provider);
      return false;
    }
    const direction = this.direction();
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ provider: provider.key, syncDirection: direction }));
    window.location.href = `/auth/${provider.key}/login?sync_direction=${direction}`;
    return false;
  };

  /**
   * From a phone or a computer: Google can't come back to this tab (it returns to localhost, or to the forwarding
   * page), so its sign-in opens in a new tab, and this one waits for the server to hear how it went.
   */
  private async signInElsewhere(provider: CalendarProviderInfo) {
    // Opened now, while it's still the tap: browsers block a tab opened after waiting for the server
    const tab = window.open('', '_blank');
    this.formError.set(null);
    this.pasteError.set(null);
    this.pasted.set('');
    let started: StartedSignIn;
    try {
      started = await this.api.send<StartedSignIn>('POST', '/api/calendar-accounts/oauth/start', {
        provider: provider.key,
        sync_direction: this.direction(),
      });
    } catch (err) {
      tab?.close();
      if (err instanceof ApiError && err.reported) return;
      this.formError.set(err instanceof Error ? err.message : String(err));
      return;
    }
    if (started.via === 'here') {
      // The server sees this as the calendar's own device after all: back to localhost in this tab
      tab?.close();
      window.location.href = started.url;
      return;
    }
    if (tab) tab.location.href = started.url;
    this.waiting.set({ via: started.via, url: started.url, signIn: started.sign_in });
    const since = Date.now();
    clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (Date.now() - since > WAIT_LIMIT_MS) {
        this.stopWaiting();
        this.formError.set('That sign-in took too long. Please connect again.');
        return;
      }
      void this.checkSignIn(started.sign_in);
    }, POLL_MS);
  }

  private async checkSignIn(signIn: string) {
    let result: { state: 'waiting' | 'done' | 'failed'; account_id?: number; error?: string };
    try {
      result = await this.api.get(`/api/calendar-accounts/oauth/${encodeURIComponent(signIn)}`);
    } catch {
      return; // tried again at the next tick
    }
    if (this.waiting()?.signIn !== signIn || result.state === 'waiting') return;
    this.stopWaiting();
    if (result.state === 'done' && result.account_id) {
      await this.signedIn(String(result.account_id));
    } else {
      this.formError.set(result.error || "Connecting the account didn't work. Please try again.");
    }
  }

  /** The address the sign-in tab ended on, pasted here: the server finishes the sign-in from it. */
  protected async finishPasted() {
    if (this.connecting()) return;
    this.connecting.set(true);
    this.pasteError.set(null);
    try {
      const { account_id } = await this.api.send<{ account_id: number }>(
        'POST',
        '/api/calendar-accounts/oauth/finish',
        { address: this.pasted() },
      );
      this.stopWaiting();
      await this.signedIn(String(account_id));
    } catch (err) {
      if (err instanceof ApiError && err.reported) return;
      this.pasteError.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.connecting.set(false);
    }
  }

  protected stopWaiting() {
    clearInterval(this.pollTimer);
    this.waiting.set(null);
  }

  private async signedIn(accountId: string) {
    this.accountId = accountId;
    await this.loadCalendarsForPicking(accountId);
    this.wizard().goTo('pick-calendars');
  }

  private async connectWithForm(provider: CalendarProviderInfo) {
    if (this.connecting()) return;
    this.connecting.set(true);
    this.formError.set(null);
    try {
      const { account_id } = await this.api.send<{ account_id: number }>(
        'POST',
        `/api/calendar-accounts/connect/${provider.key}`,
        {
          fields: this.fieldValues(),
          // Reconnecting (a new password) keeps the account's sync direction as it is
          ...(this.reconnectProvider() ? {} : { sync_direction: this.direction() }),
        },
      );
      this.accountId = String(account_id);
      await this.loadCalendarsForPicking(this.accountId);
      this.wizard().goTo('pick-calendars');
    } catch (err) {
      if (err instanceof ApiError && err.reported) return; // already shown (server down)
      this.formError.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.connecting.set(false);
    }
  }

  // Returning from OAuth: the fragment looks like
  // connect-wizard=pick-calendars&account_id=3
  async ngAfterViewInit() {
    const params = new URLSearchParams(this.route.snapshot.fragment ?? '');
    if (params.get('connect-wizard') === 'error') {
      // A sign-in that didn't work (cancelled, expired, refused): back on the sign-in step with the reason
      this.router.navigate([], { relativeTo: this.route, replaceUrl: true });
      this.resumeAfterError(params.get('message') || "Connecting the account didn't work. Please try again.");
      return;
    }
    const accountId = params.get('account_id');
    if (params.get('connect-wizard') !== 'pick-calendars' || !accountId) return;

    // Clear the fragment so a refresh doesn't reopen this
    this.router.navigate([], { relativeTo: this.route, replaceUrl: true });

    this.accountId = accountId;
    await this.loadCalendarsForPicking(accountId);
    this.wizard().goTo('pick-calendars');
  }

  private resumeAfterError(message: string) {
    let saved: { provider?: string; syncDirection?: 'pull' | 'two_way' } | null;
    try {
      saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null');
    } catch {
      saved = null; // unreadable: start from the first step
    }
    if (saved?.provider) {
      this.provider.set(saved.provider);
      if (saved.syncDirection) this.direction.set(saved.syncDirection);
      this.wizard().goTo('sync-options');
    }
    this.formError.set(message);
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
        synced_via?: string | null;
      }[];
    }[];
    try {
      // all=1: every calendar in the account, not only the ones picked before
      accounts = await this.api.get('/api/calendar-accounts?all=1');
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
        enabled: !c.synced_via && (firstConnect || !!c.sync_enabled),
        syncedVia: c.synced_via ?? null,
      })),
    );
  }

  protected setAll(checked: boolean) {
    this.calendars.update((list) => list.map((c) => ({ ...c, enabled: checked && !c.syncedVia })));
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

import { AfterViewInit, Component, computed, inject, output, signal, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Button } from '../../../base-components/button/button';
import { Dialog } from '../../../base-components/dialog/dialog';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';

const STORAGE_KEY = 'hl-connect-wizard-state';
const PROVIDERS = [
  { key: 'google', label: 'Google Calendar', icon: 'google' },
  // { key: 'outlook', label: 'Outlook Calendar', icon: 'outlook' }, // when implemented
];

interface PickerCalendar { id: number; name: string; enabled: boolean; }

@Component({
  selector: 'hl-connect-calendar-wizard',
  imports: [Dialog, Wizard, WizardStep, Button],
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
  protected allChecked = computed(() =>
    this.calendars().length > 0 && this.calendars().every(c => c.enabled));

  private wizard = viewChild.required(Wizard);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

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

    await this.loadCalendarsForPicking(accountId);
    this.wizard().goTo('pick-calendars');
  }

  private async loadCalendarsForPicking(accountId: string) {
    const res = await fetch('/api/calendar-accounts');
    const accounts: { id: number; calendars: { id: number; calendar_id: string; summary?: string; sync_enabled: boolean | number }[] }[] =
      await res.json();
    const account = accounts.find(a => String(a.id) === accountId);
    if (!account) return;
    this.calendars.set(account.calendars.map(c => ({
      id: c.id, name: c.summary || c.calendar_id, enabled: !!c.sync_enabled,
    })));
  }

  protected setAll(checked: boolean) {
    this.calendars.update(list => list.map(c => ({ ...c, enabled: checked })));
  }

  protected setOne(id: number, checked: boolean) {
    this.calendars.update(list => list.map(c => (c.id === id ? { ...c, enabled: checked } : c)));
  }

  protected async finish() {
    await Promise.all(this.calendars().map(c =>
      fetch(`/api/synced-calendars/${c.id}/set`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: c.enabled }),
      })));
    sessionStorage.removeItem(STORAGE_KEY);
    fetch('/api/calendar/sync', { method: 'POST' }).catch(() => {});
    this.finished.emit();
  }
}
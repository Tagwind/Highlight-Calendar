import { Component, computed, inject, output, signal } from '@angular/core';
import { Button, CopyField, Dialog, TextInput } from '../../../base-components';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';
import { ApiClient } from '../../../services/api-client';
import { GoogleSetupStatus, SetupStatus } from '../../../models';

/** The Google Cloud pages each step opens, in a new tab. */
export const GOOGLE_CLOUD_LINKS = {
  createProject: 'https://console.cloud.google.com/projectcreate',
  calendarApi: 'https://console.cloud.google.com/apis/library/calendar-json.googleapis.com',
  authOverview: 'https://console.cloud.google.com/auth/overview',
  branding: 'https://console.cloud.google.com/auth/branding',
  audience: 'https://console.cloud.google.com/auth/audience',
  createClient: 'https://console.cloud.google.com/auth/clients/create',
};

/** What Google's Branding page needs before it lets an app be published: the project's own pages, the same for
 * every household (PRIVACY.md in the repository). */
export const GOOGLE_BRANDING = {
  homePage: 'https://github.com/Tagwind/Highlight-Calendar',
  privacyPolicy: 'https://github.com/Tagwind/Highlight-Calendar/blob/main/PRIVACY.md',
  domain: 'github.com',
};

/**
 * Sets up Google Calendar on this calendar: walks through making the Google Cloud client that Google sign-ins go
 * through (it can't be made for people: Google wants each app to have its own), then takes the file Google
 * downloads for it, or its two values. The server checks it with Google and saves it, so it works at once, with no
 * .env edit and no restart (blueprints/google_setup.py). Opened from Settings > Calendars, and so from the setup
 * wizard's Calendars step too.
 *
 * finished(true): set up, on the wall display, so the account can be connected right away.
 */
@Component({
  selector: 'hl-google-setup-wizard',
  imports: [Dialog, Wizard, WizardStep, Button, CopyField, TextInput],
  templateUrl: './google-setup-wizard.html',
  styleUrl: './google-setup-wizard.scss',
})
export class GoogleSetupWizard {
  private api = inject(ApiClient);

  closed = output<void>();
  finished = output<boolean>();

  protected readonly links = GOOGLE_CLOUD_LINKS;
  protected readonly branding = GOOGLE_BRANDING;
  protected status = signal<GoogleSetupStatus | null>(null);
  /** This calendar's address for a computer, for doing the Google Cloud part there. */
  protected computerAddress = signal<string | null>(null);
  protected onServer = signal(false);

  protected mode = signal<'file' | 'paste'>('file');
  protected fileName = signal<string | null>(null);
  private fileText = signal<string | null>(null);
  protected clientId = signal('');
  protected clientSecret = signal('');
  protected saving = signal(false);
  protected error = signal<string | null>(null);
  protected warning = signal<string | null>(null);

  protected readonly redirectUri = computed(() => this.status()?.redirect_uri ?? '');

  constructor() {
    this.load();
  }

  private async load() {
    try {
      this.status.set(await this.api.get<GoogleSetupStatus>('/api/calendar-accounts/google/setup'));
    } catch {
      // ApiClient has said the server can't be reached
    }
    try {
      const setup = await this.api.get<SetupStatus>('/api/settings/setup');
      this.computerAddress.set(setup.addresses?.[0] ?? null);
      this.onServer.set(!!setup.on_server);
    } catch {
      // only for the tip on the first step
    }
  }

  protected async pickFile(event: Event) {
    const file = (event.target as HTMLInputElement).files?.[0];
    this.error.set(null);
    if (!file) return;
    this.fileName.set(file.name);
    this.fileText.set(await file.text());
  }

  /** The "Give it to the calendar" step's Next: checks and saves. False keeps the wizard there. */
  protected readonly saveClient = async (): Promise<boolean> => {
    this.error.set(null);
    let body: Record<string, string>;
    if (this.mode() === 'file') {
      const text = this.fileText();
      if (!text) {
        this.error.set('Choose the file you downloaded from Google Cloud first.');
        return false;
      }
      body = { client_json: text };
    } else {
      body = { client_id: this.clientId(), client_secret: this.clientSecret() };
    }
    this.saving.set(true);
    try {
      const saved = await this.api.send<GoogleSetupStatus>('PUT', '/api/calendar-accounts/google/setup', body);
      this.status.set(saved);
      this.warning.set(saved.warning ?? null);
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.saving.set(false);
    }
  };

  protected finish() {
    this.finished.emit(true); // connect an account now: it works from any browser
  }
}

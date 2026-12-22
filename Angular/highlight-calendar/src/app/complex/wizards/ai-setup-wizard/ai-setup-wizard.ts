import { Component, computed, DestroyRef, inject, output, signal } from '@angular/core';
import { Button, CopyField, Dialog, TextInput } from '../../../base-components';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';
import { AiSettings, ConnectionTest, SetupStatus } from '../../../models';
import { AiSettingsService, ApiClient, LiveUpdatesService } from '../../../services';

/** Where the AI runs: a PC with a graphics card (fast), or a computer without one, such as a second Pi or a NAS. */
export type AiComputer = 'pc' | 'small';

/** The pages the steps open, in a new tab. */
export const AI_SETUP_LINKS = {
  dockerDesktop: 'https://www.docker.com/products/docker-desktop/',
  python: 'https://www.python.org/downloads/windows/',
  piImager: 'https://www.raspberrypi.com/software/',
  gmailSignup: 'https://accounts.google.com/signup',
  twoStep: 'https://myaccount.google.com/signinoptions/twosv',
  appPasswords: 'https://myaccount.google.com/apppasswords',
};

/** How often the "run the script" step looks for the settings the script sends, besides live updates. */
const POLL_MS = 5000;

/** An address with an IPv4 host: Hermes runs in Docker, which can't look up .local names. */
const IP_ADDRESS = /^https?:\/\/\d{1,3}(\.\d{1,3}){3}(:\d+)?$/;

/**
 * Sets up the AI on a computer at home: Ollama (Scan event) and, if wanted, Hermes (email, Plan with AI). The
 * calendar can't reach into that computer, so the work is done there by a script the calendar hands out
 * (integrations/hermes-setup, GET /api/settings/ai/setup-script). This walks through what a person has to do (pick
 * the computer, install Docker, make Hermes' Gmail account), shows the command to run, watches for the settings
 * the script sends, and checks them. Opened from Settings > AI & email.
 */
@Component({
  selector: 'hl-ai-setup-wizard',
  imports: [Dialog, Wizard, WizardStep, Button, CopyField, TextInput],
  templateUrl: './ai-setup-wizard.html',
  styleUrl: './ai-setup-wizard.scss',
})
export class AiSetupWizard {
  private readonly api = inject(ApiClient);
  private readonly ai = inject(AiSettingsService);

  readonly closed = output<void>();
  readonly finished = output<void>();

  protected readonly links = AI_SETUP_LINKS;
  protected readonly computer = signal<AiComputer>('pc');
  /** The calendar's address for the AI computer, by IP. */
  protected readonly calendarAddress = signal(window.location.origin);
  /** This calendar's address for a computer, for doing the setup there. */
  protected readonly computerAddress = signal<string | null>(null);
  protected readonly onServer = signal(false);

  protected readonly settings = signal<AiSettings | null>(null);
  /** The settings when the wizard opened, to tell when the script has sent new ones. */
  private before: string | null = null;
  /** The script has sent its settings since the wizard opened. */
  protected readonly scriptDone = signal(false);

  protected readonly ollamaTest = signal<ConnectionTest | null>(null);
  protected readonly hermesTest = signal<ConnectionTest | null>(null);
  protected readonly checking = signal(false);
  protected readonly testAddress = signal('');
  protected readonly emailTest = signal<ConnectionTest | null>(null);
  protected readonly sending = signal(false);

  protected readonly command = computed(() => {
    const base = this.calendarAddress();
    const script = `${base}/api/settings/ai/setup-script`;
    return this.computer() === 'pc'
      ? `curl.exe -o setup_ai.py ${script}; py setup_ai.py --calendar ${base}`
      : `curl -o setup_ai.py ${script} && python3 setup_ai.py --calendar ${base}`;
  });
  protected readonly hermesSetUp = computed(() => !!this.settings()?.hermes_url);

  constructor() {
    void this.load();
    inject(LiveUpdatesService).on(['ai_settings'], () => void this.refresh(true));
    const poll = setInterval(() => void this.refresh(false), POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(poll));
  }

  private async load() {
    try {
      const setup = await this.api.get<SetupStatus>('/api/settings/setup');
      const addresses = setup.addresses ?? [];
      this.computerAddress.set(addresses[0] ?? null);
      this.onServer.set(!!setup.on_server);
      const byIp = addresses.find((a) => IP_ADDRESS.test(a));
      if (byIp) this.calendarAddress.set(byIp);
    } catch {
      // the page's own address is used
    }
    try {
      const saved = await this.ai.get();
      this.settings.set(saved);
      this.before = JSON.stringify(saved);
    } catch {
      // ApiClient has said the server can't be reached
    }
  }

  /** Looks at the settings again. `announced`: the server said they changed, so the script has run. */
  private async refresh(announced: boolean) {
    if (this.before === null) return;
    try {
      const saved = await this.ai.get();
      this.settings.set(saved);
      if (announced || JSON.stringify(saved) !== this.before) this.scriptDone.set(true);
    } catch {
      // tried again at the next poll
    }
  }

  /** The "run the script" step's Next: starts the checks the last step shows. Never holds the wizard there. */
  protected readonly startChecks = async (): Promise<boolean> => {
    void this.check();
    return true;
  };

  protected async check() {
    this.checking.set(true);
    this.ollamaTest.set(null);
    this.hermesTest.set(null);
    try {
      const saved = await this.ai.get();
      this.settings.set(saved);
      const [ollama, hermes] = await Promise.all([
        this.ai.testOllama(),
        saved.hermes_url ? this.ai.testHermes() : Promise.resolve(null),
      ]);
      this.ollamaTest.set(ollama);
      this.hermesTest.set(hermes);
    } catch (err) {
      this.ollamaTest.set({ ok: false, message: err instanceof Error ? err.message : "Couldn't check" });
    } finally {
      this.checking.set(false);
    }
  }

  protected async sendTestEmail() {
    this.sending.set(true);
    this.emailTest.set(null);
    try {
      this.emailTest.set(await this.ai.testEmail(this.testAddress()));
    } catch (err) {
      this.emailTest.set({ ok: false, message: err instanceof Error ? err.message : "Couldn't send the test email" });
    } finally {
      this.sending.set(false);
    }
  }
}

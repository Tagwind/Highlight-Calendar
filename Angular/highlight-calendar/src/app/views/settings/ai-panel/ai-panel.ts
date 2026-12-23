import { Component, computed, inject, output, signal, WritableSignal } from '@angular/core';
import { Button, TextInput, Toggle } from '../../../base-components';
import { AiSetupWizard } from '../../../complex/wizards/ai-setup-wizard/ai-setup-wizard';
import { AiSettings, AiSettingsChanges, ConnectionTest, SettingSource } from '../../../models';
import { AiSettingsService, LiveUpdatesService, SetupService } from '../../../services';

/** The step-by-step guide to setting up Ollama and Hermes. */
const GUIDE_URL = 'https://github.com/Tagwind/Highlight-Calendar/blob/main/docs/LOCAL_AI.md';

/** How long typing in an address box pauses before it is saved. */
const SAVE_DELAY_MS = 800;

type AddressKey = 'ollama_url' | 'ollama_model' | 'hermes_url';
type SecretKey = 'hermes_email_secret' | 'hermes_meal_plan_secret';

const SOURCE_KEYS: Record<AddressKey, keyof AiSettings> = {
  ollama_url: 'ollama_url_source',
  ollama_model: 'ollama_model_source',
  hermes_url: 'hermes_url_source',
};

/**
 * Settings › AI & email: where Ollama (reads photos for events) and Hermes (sends email, plans meals) are, and
 * Hermes' route secrets. What is saved here wins over the server's .env file; an empty box uses .env again.
 */
@Component({
  selector: 'hl-ai-panel',
  imports: [AiSetupWizard, Button, TextInput, Toggle],
  templateUrl: './ai-panel.html',
  styleUrl: './ai-panel.scss',
})
export class AiPanel {
  private readonly ai = inject(AiSettingsService);
  private readonly setup = inject(SetupService);
  protected readonly guideUrl = GUIDE_URL;
  /** The kiosk has no way back from a new window, so the wall display shows the guide's address instead of a link. */
  protected readonly onWallDisplay = () => this.setup.status()?.on_server ?? false;

  /** Something was saved, so whether email works may have changed. */
  readonly changed = output<AiSettings>();

  protected readonly settings = signal<AiSettings | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** The "Set up the AI" wizard, which has a script on the AI computer fill these in. */
  protected readonly wizardOpen = signal(false);
  protected readonly speedError = signal<string | null>(null);
  /** Ollama or Hermes has an address (saved here or in .env), so the wizard offers to set it up again instead. */
  protected readonly setUp = computed(() => {
    const saved = this.settings();
    return !!saved && (saved.ollama_url_source !== 'default' || !!saved.hermes_url);
  });

  /** The boxes hold only what is saved in Settings; a value from .env or the default shows as the placeholder. */
  protected readonly boxes: Record<AddressKey, WritableSignal<string>> = {
    ollama_url: signal(''),
    ollama_model: signal(''),
    hermes_url: signal(''),
  };
  protected readonly errors: Record<AddressKey | SecretKey, WritableSignal<string | null>> = {
    ollama_url: signal(null),
    ollama_model: signal(null),
    hermes_url: signal(null),
    hermes_email_secret: signal(null),
    hermes_meal_plan_secret: signal(null),
  };
  private readonly timers = new Map<AddressKey, ReturnType<typeof setTimeout>>();

  /** A secret is typed, then saved with its button; the box empties once it is. */
  protected readonly secrets: Record<SecretKey, WritableSignal<string>> = {
    hermes_email_secret: signal(''),
    hermes_meal_plan_secret: signal(''),
  };
  protected readonly savingSecret = signal<SecretKey | null>(null);

  protected readonly ollamaTest = signal<ConnectionTest | null>(null);
  protected readonly hermesTest = signal<ConnectionTest | null>(null);
  protected readonly testing = signal<'ollama' | 'hermes' | 'email' | null>(null);
  /** Where "Send a test email" sends it. */
  protected readonly testAddress = signal('');
  protected readonly emailTest = signal<ConnectionTest | null>(null);

  constructor() {
    void this.load();
    // Changed on another screen (this one's own saves aren't announced back to it)
    inject(LiveUpdatesService).on(['ai_settings'], () => void this.load());
  }

  private async load() {
    try {
      this.show(await this.ai.get());
      this.loadError.set(null);
    } catch (err) {
      this.loadError.set(err instanceof Error ? err.message : "Couldn't load the AI settings");
    }
  }

  /** Shows what the server has, leaving any box that is still being typed in alone. */
  private show(saved: AiSettings) {
    this.settings.set(saved);
    for (const key of Object.keys(this.boxes) as AddressKey[]) {
      if (this.timers.has(key)) continue;
      this.boxes[key].set(saved[SOURCE_KEYS[key]] === 'settings' ? (saved[key] as string) : '');
    }
  }

  /** The value in use when a box is empty, and where it comes from, in words. */
  protected fallback(key: AddressKey): string {
    const saved = this.settings();
    if (!saved || saved[SOURCE_KEYS[key]] === 'settings') return '';
    const value = saved[key] as string;
    if (!value) return 'Not set up';
    return saved[SOURCE_KEYS[key]] === 'env'
      ? `Using ${value} from the server's .env file`
      : `Using the default, ${value}`;
  }

  protected placeholder(key: AddressKey, example: string): string {
    const saved = this.settings();
    return (saved && saved[SOURCE_KEYS[key]] !== 'settings' && (saved[key] as string)) || example;
  }

  protected onAddress(key: AddressKey, value: string) {
    this.boxes[key].set(value);
    if (key === 'hermes_url') this.hermesTest.set(null);
    else this.ollamaTest.set(null);
    clearTimeout(this.timers.get(key));
    this.timers.set(
      key,
      setTimeout(() => void this.saveAddress(key), SAVE_DELAY_MS),
    );
  }

  private async saveAddress(key: AddressKey): Promise<boolean> {
    clearTimeout(this.timers.get(key));
    const sent = this.boxes[key]();
    try {
      const saved = await this.save({ [key]: sent });
      this.errors[key].set(null);
      this.timers.delete(key);
      // Show the address as the server keeps it (http:// added, a trailing slash gone), unless typing went on
      if (this.boxes[key]() === sent) this.show(saved);
      return true;
    } catch (err) {
      this.timers.delete(key);
      this.errors[key].set(err instanceof Error ? err.message : 'Could not save');
      return false;
    }
  }

  /** Saves whatever is still waiting for typing to pause. */
  private async flush(keys: AddressKey[]): Promise<boolean> {
    const pending = keys.filter((key) => this.timers.has(key));
    const results = await Promise.all(pending.map((key) => this.saveAddress(key)));
    return results.every(Boolean);
  }

  /** The AI computer has no graphics card: the app waits longer for it (the setup script sets this). */
  protected async setSlow(slow: boolean) {
    try {
      await this.save({ ai_speed: slow ? 'slow' : 'fast' });
      this.speedError.set(null);
    } catch (err) {
      this.speedError.set(err instanceof Error ? err.message : 'Could not save');
    }
  }

  protected onWizardClosed() {
    this.wizardOpen.set(false);
    void this.load(); // what the script saved
  }

  protected async saveSecret(key: SecretKey) {
    const secret = this.secrets[key]().trim();
    if (!secret) return;
    await this.storeSecret(key, secret);
  }

  /** Removes the secret saved here, so the one in .env (if any) is used again. */
  protected async forgetSecret(key: SecretKey) {
    await this.storeSecret(key, '');
  }

  private async storeSecret(key: SecretKey, secret: string) {
    this.savingSecret.set(key);
    try {
      await this.save({ [key]: secret });
      this.secrets[key].set('');
      this.errors[key].set(null);
    } catch (err) {
      this.errors[key].set(err instanceof Error ? err.message : 'Could not save');
    } finally {
      this.savingSecret.set(null);
    }
  }

  private async save(changes: AiSettingsChanges): Promise<AiSettings> {
    const saved = await this.ai.save(changes);
    this.settings.set(saved);
    this.changed.emit(saved);
    return saved;
  }

  protected async testOllama() {
    this.testing.set('ollama');
    this.ollamaTest.set(null);
    try {
      if (!(await this.flush(['ollama_url', 'ollama_model']))) return;
      this.ollamaTest.set(await this.ai.testOllama());
    } catch (err) {
      this.ollamaTest.set({ ok: false, message: err instanceof Error ? err.message : "Couldn't test Ollama" });
    } finally {
      this.testing.set(null);
    }
  }

  protected async testHermes() {
    this.testing.set('hermes');
    this.hermesTest.set(null);
    try {
      if (!(await this.flush(['hermes_url']))) return;
      this.hermesTest.set(await this.ai.testHermes());
    } catch (err) {
      this.hermesTest.set({ ok: false, message: err instanceof Error ? err.message : "Couldn't test Hermes" });
    } finally {
      this.testing.set(null);
    }
  }

  /** Sends a test email through Hermes, saving a secret that was typed but not saved yet first. */
  protected async testEmail() {
    this.testing.set('email');
    this.emailTest.set(null);
    try {
      if (!(await this.flush(['hermes_url']))) return;
      if (this.secrets.hermes_email_secret().trim()) {
        await this.saveSecret('hermes_email_secret');
        if (this.errors.hermes_email_secret()) return; // shown under the secret
      }
      this.emailTest.set(await this.ai.testEmail(this.testAddress()));
    } catch (err) {
      this.emailTest.set({ ok: false, message: err instanceof Error ? err.message : "Couldn't send the test email" });
    } finally {
      this.testing.set(null);
    }
  }

  /** Whether a secret is set, and where. */
  protected secretState(set: boolean, source: SettingSource): string {
    if (!set) return 'Not set';
    return source === 'settings' ? 'Saved' : "Set in the server's .env file";
  }
}

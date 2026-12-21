import { AfterViewInit, Component, inject, viewChild } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { QrCode } from '../../base-components';
import { Wizard } from '../../complex/wizards/wizard/wizard';
import { WizardStep } from '../../complex/wizards/wizard-step/wizard-step';
import { isPhoneSized } from '../../device';
import { ConfirmService, SETUP_OPEN_KEY, SetupService, ToastService } from '../../services';
import { AiPanel } from '../settings/ai-panel/ai-panel';
import { BackupPanel } from '../settings/backup-panel/backup-panel';
import { BasicsPanel } from '../settings/basics-panel/basics-panel';
import { CalendarAccountsPanel } from '../settings/calendar-accounts-panel/calendar-accounts-panel';
import { Profiles } from '../settings/profiles/profiles';
import { WeatherPanel } from '../settings/weather-panel/weather-panel';

/**
 * The setup wizard: opens instead of Home until it is finished or skipped (SetupService), and from Settings any time.
 * Each step is a Settings panel, so whatever is changed is saved straight away and Next doubles as Skip.
 */
@Component({
  selector: 'hl-setup',
  imports: [
    AiPanel,
    BackupPanel,
    BasicsPanel,
    CalendarAccountsPanel,
    Profiles,
    QrCode,
    WeatherPanel,
    Wizard,
    WizardStep,
  ],
  templateUrl: './setup.html',
  styleUrl: './setup.scss',
})
export class Setup implements AfterViewInit {
  protected readonly setup = inject(SetupService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);
  private readonly wizard = viewChild.required(Wizard);

  /** On the wall display, Google's sign-in works; elsewhere it has to be done there (calendar_accounts.py). */
  protected readonly onWallDisplay = () => this.setup.status()?.on_server ?? true;

  constructor() {
    // Google's sign-in leaves the app and comes back to "/#connect-wizard=...": this sends it back here
    sessionStorage.setItem(SETUP_OPEN_KEY, '1');
    if (!this.setup.status()) void this.setup.load();
  }

  ngAfterViewInit() {
    // Back from Google's sign-in: the Calendars step, where its panel picks the sign-in up
    if (this.route.snapshot.fragment?.startsWith('connect-wizard=')) this.wizard().goTo('calendars');
  }

  protected async finish() {
    try {
      await this.setup.finish();
    } catch (err) {
      this.toast.show({
        title: "Couldn't save that setup is done",
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
      return;
    }
    await this.router.navigate([isPhoneSized() ? '/companion' : '/home']);
  }

  protected async skip() {
    const sure = await this.confirm.ask({
      title: 'Skip the rest of setup?',
      message: 'What is set up so far is kept. Everything else is in Settings, and setup can be run again there.',
      confirmLabel: 'Skip',
    });
    if (sure) await this.finish();
  }
}

import { Component, computed, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Button, QrCode } from '../../base-components';
import { ConfirmService, LiveUpdatesService, SetupService, ToastService } from '../../services';

/**
 * The wall display's first screen on a new install: a QR code that opens the setup wizard on a phone, where typing
 * is easier, or the wizard here. It moves on to Home by itself once setup is finished on the phone.
 */
@Component({
  selector: 'hl-welcome',
  imports: [Button, QrCode],
  templateUrl: './welcome.html',
  styleUrl: './welcome.scss',
})
export class Welcome {
  protected readonly setup = inject(SetupService);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  protected readonly setupUrl = computed(() => `${this.setup.ipAddress()}/setup`);

  constructor() {
    // The phone finishing setup is announced as a settings change (PUT /api/settings/setup)
    inject(LiveUpdatesService).on(['settings'], () => void this.checkDone());
    if (!this.setup.status()) void this.setup.load();
  }

  private async checkDone() {
    if ((await this.setup.load())?.complete) await this.router.navigate(['/home']);
  }

  protected setUpHere() {
    void this.router.navigate(['/setup']);
  }

  protected async skip() {
    const sure = await this.confirm.ask({
      title: 'Skip setup?',
      message: 'The calendar starts empty. Everything can be set up in Settings, and setup can be run again there.',
      confirmLabel: 'Skip',
    });
    if (!sure) return;
    try {
      await this.setup.finish();
      await this.router.navigate(['/home']);
    } catch (err) {
      this.toast.show({
        title: "Couldn't skip setup",
        description: err instanceof Error ? err.message : undefined,
        kind: 'error',
      });
    }
  }
}

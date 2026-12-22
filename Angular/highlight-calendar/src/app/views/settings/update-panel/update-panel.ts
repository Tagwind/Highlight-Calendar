import { Component, computed, DestroyRef, ElementRef, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { AppSettingsService, ConfirmService, UpdateService } from '../../../services';
import { CopyField, Toggle } from '../../../base-components';
import { formatWhen } from '../../../utils/time-utils';

/**
 * Settings › General › Updates: the version this calendar runs, and updates from GitHub. The server checks by itself
 * twice a day (and the notification center says when there's one); this checks now and installs it. Installing
 * restarts the calendar, and every open screen reloads by itself once it is back.
 */
@Component({
  selector: 'hl-update-panel',
  imports: [CopyField, Toggle],
  templateUrl: './update-panel.html',
  styleUrl: './update-panel.scss',
})
export class UpdatePanel {
  protected readonly updates = inject(UpdateService);
  private readonly appSettings = inject(AppSettingsService);
  private readonly confirm = inject(ConfirmService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  protected readonly status = this.updates.status;
  protected readonly checking = signal(false);
  protected readonly actionError = signal<string | null>(null);

  /** "1.0.0 (540b17c)". */
  protected readonly version = computed(() => {
    const s = this.status();
    if (!s) return '';
    return s.commit ? `${s.version} (${s.commit})` : s.version;
  });

  /** Installing or restarting: the buttons wait. */
  protected readonly busy = computed(() =>
    ['installing', 'restarting', 'rebooting'].includes(this.status()?.state ?? ''),
  );

  /** "Version 1.1.0 is available" or "An update is available". */
  protected readonly availableTitle = computed(() => {
    const s = this.status();
    const update = s?.available;
    if (!s || !update) return '';
    return update.version && update.version !== s.version
      ? `Version ${update.version} is available`
      : 'An update is available';
  });

  /** How many changes aren't in the list, which holds the newest few. */
  protected readonly moreChanges = computed(() => {
    const update = this.status()?.available;
    return update ? update.count - update.changes.length : 0;
  });

  protected readonly lastChecked = computed(() => {
    const at = this.status()?.checked_at;
    return at
      ? `Checked ${formatWhen(new Date(at), this.appSettings.timeFormat())}`
      : 'It checks a few minutes after starting';
  });

  constructor() {
    const loaded = this.updates.load();
    // Opened from the notification (Settings#updates): brought into view once it has its full height
    inject(ActivatedRoute)
      .fragment.pipe(takeUntilDestroyed(inject(DestroyRef)))
      .subscribe((f) => {
        if (f !== 'updates') return;
        void loaded.then(() => setTimeout(() => this.host.nativeElement.scrollIntoView?.({ block: 'start' })));
      });
  }

  /** The switch: whether an update that needs the Pi restarted restarts it by itself. */
  protected async setAutoRestart(on: boolean) {
    this.actionError.set(null);
    try {
      await this.updates.setAutoRestart(on);
    } catch (err) {
      this.actionError.set(err instanceof Error ? err.message : "Couldn't change it");
      await this.updates.load(); // the switch shows what's saved
    }
  }

  protected async checkNow() {
    this.checking.set(true);
    this.actionError.set(null);
    try {
      await this.updates.check();
    } catch (err) {
      this.actionError.set(err instanceof Error ? err.message : "Couldn't check for updates");
    } finally {
      this.checking.set(false);
    }
  }

  protected async install() {
    const sure = await this.confirm.ask({
      title: 'Install the update?',
      message:
        'The calendar restarts to finish, which takes a minute or two. Every open screen reloads by itself when ' +
        "it's back.",
      confirmLabel: 'Install',
    });
    if (!sure) return;
    this.actionError.set(null);
    try {
      await this.updates.install();
    } catch (err) {
      this.actionError.set(err instanceof Error ? err.message : "Couldn't start the update");
    }
  }
}

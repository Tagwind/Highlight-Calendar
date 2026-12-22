import { Component, computed, inject, output, signal } from '@angular/core';
import { Button, Dialog, TextInput } from '../../../base-components';
import { Wizard } from '../wizard/wizard';
import { WizardStep } from '../wizard-step/wizard-step';
import { SlideshowService } from '../../../services/slideshow.service';

/**
 * Connects the sleep slideshow to a photo share on a NAS or another computer: the share's address and a login, then a
 * folder picked from it. The server reads the share itself over SMB (photo_share.py), so there's nothing to mount or
 * set up on the Pi. Opened from Settings › General › Sleep screen.
 *
 * finished: the slideshow now uses the share (with how many photos it found).
 */
@Component({
  selector: 'hl-photo-share-wizard',
  imports: [Dialog, Wizard, WizardStep, Button, TextInput],
  templateUrl: './photo-share-wizard.html',
  styleUrl: './photo-share-wizard.scss',
})
export class PhotoShareWizard {
  private slideshow = inject(SlideshowService);

  closed = output<void>();
  finished = output<number>();

  protected address = signal('');
  protected user = signal('');
  protected password = signal('');

  protected host = signal('');
  protected share = signal('');
  /** The folder open in the picker, inside the share: '' for the share itself, else "Family/2024". */
  protected folder = signal('');
  protected folders = signal<string[]>([]);
  protected count = signal(0);

  protected busy = signal(false);
  protected error = signal<string | null>(null);

  /** \\nas\photos\Family\2024: where the picker is. */
  protected readonly where = computed(() =>
    ['\\\\' + this.host(), this.share(), ...this.folder().split('/').filter(Boolean)].join('\\'),
  );

  /** The sign-in step's Next: signs in, and opens the picker where the address pointed. */
  protected readonly signIn = async (): Promise<boolean> => {
    this.error.set(null);
    if (!this.address().trim() || !this.user().trim() || !this.password()) {
      this.error.set('Fill in the share, the username and the password.');
      return false;
    }
    this.busy.set(true);
    try {
      const result = await this.slideshow.signInToShare(this.address(), this.user(), this.password());
      this.host.set(result.host);
      this.share.set(result.share);
      this.folder.set(result.folder);
      this.folders.set(result.folders);
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  };

  protected async open(name: string) {
    await this.go(this.folder() ? `${this.folder()}/${name}` : name);
  }

  protected async up() {
    await this.go(this.folder().split('/').slice(0, -1).join('/'));
  }

  private async go(folder: string) {
    this.error.set(null);
    this.busy.set(true);
    try {
      const { folders } = await this.slideshow.shareFolders(this.share(), folder);
      this.folder.set(folder);
      this.folders.set(folders);
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
    } finally {
      this.busy.set(false);
    }
  }

  /** The picker's Next: the slideshow uses the open folder, once the server has looked through it. */
  protected readonly useFolder = async (): Promise<boolean> => {
    this.error.set(null);
    this.busy.set(true);
    try {
      const result = await this.slideshow.useShareFolder(this.share(), this.folder());
      this.count.set(result.count ?? 0);
      return true;
    } catch (err) {
      this.error.set(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      this.busy.set(false);
    }
  };

  protected finish() {
    this.finished.emit(this.count());
  }
}

import { computed, inject, Injectable } from '@angular/core';
import { AppSettingsService } from './app-settings.service';
import { ProfileService } from './profile.service';

/**
 * Which profiles have a list on the task screen. A hidden profile keeps its tasks, its stars and its place in the
 * order; it just has no list. The server remembers the hidden profiles, not the shown ones, so a new profile starts
 * out shown, and the choice is the same in every browser.
 */
@Injectable({ providedIn: 'root' })
export class TaskProfileFilter {
  private profiles = inject(ProfileService);
  private settings = inject(AppSettingsService);

  /** Ids of the profiles that are shown. */
  readonly visibleIds = computed(() =>
    this.profiles.profiles
      .value()
      .map((p) => p.id)
      .filter((id) => this.isVisible(id)),
  );

  isVisible(profileId: number): boolean {
    return !this.settings.taskHiddenProfiles().includes(profileId);
  }

  /** Shows exactly the profiles in `visible`, out of all the profiles there are. */
  showOnly(visible: ReadonlySet<number>, all: readonly number[]) {
    this.settings.setTaskHiddenProfiles(all.filter((id) => !visible.has(id)));
  }
}

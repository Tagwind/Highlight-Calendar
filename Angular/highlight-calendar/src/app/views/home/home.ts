import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Chip } from '../../base-components';
import { Icon } from '../../icon';
import { ListCard, PhotoFrame, WeekGlance } from '../../complex';
import { ItemList, ListItem } from '../../models';
import { ListService, ToastService } from '../../services';

/**
 * The home screen: the week at a glance on the left; the lists top right and a photo slideshow bottom right.
 * Tapping the photos opens the full-screen slideshow (Sleep) on the photo that was showing.
 */
@Component({
  imports: [Chip, Icon, ListCard, PhotoFrame, RouterLink, WeekGlance],
  selector: 'hl-home',
  styleUrl: './home.scss',
  templateUrl: './home.html',
})
export class Home {
  private readonly listService = inject(ListService);
  private readonly toast = inject(ToastService);
  private readonly router = inject(Router);

  protected readonly lists = this.listService.lists.value;

  constructor() {
    // Something may have been added from another screen since they were last loaded
    this.listService.lists.reload();
  }

  protected openSlideshow(photo: string | null) {
    void this.router.navigateByUrl('/sleep', { state: photo ? { photo } : undefined });
  }

  protected async addItem(list: ItemList, text: string) {
    try {
      await this.listService.addItem(list, text);
    } catch (err) {
      this.fail('Could not add it', err);
    }
  }

  protected async toggle(item: ListItem) {
    try {
      await this.listService.setDone(item, !item.done);
    } catch (err) {
      this.fail('Could not change it', err);
    }
  }

  private fail(title: string, err: unknown) {
    this.toast.show({ title, description: err instanceof Error ? err.message : undefined, kind: 'error' });
  }
}

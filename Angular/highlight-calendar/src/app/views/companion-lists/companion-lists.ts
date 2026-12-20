import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import { Chip, FloatingActionButton } from '../../base-components';
import { ListCard, ListFormDialog } from '../../complex';
import { ItemList, ListItem } from '../../models';
import { ConfirmService, ListService, ToastService } from '../../services';

/**
 * The companion app's lists: one list at a time, picked from a row of them at the top (Groceries first), so the one
 * being shopped from fills the screen. Items are added and ticked off as on the big screen; the bin clears Groceries
 * or To-Dos and deletes any other list, asking first. + makes a new list.
 */
@Component({
  imports: [Chip, FloatingActionButton, ListCard, ListFormDialog],
  selector: 'hl-companion-lists',
  styleUrl: './companion-lists.scss',
  templateUrl: './companion-lists.html',
  host: { '(document:visibilitychange)': 'onVisibility()' },
})
export class CompanionLists {
  private readonly listService = inject(ListService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  protected readonly lists = this.listService.lists.value;
  protected readonly loaded = computed(() => this.listService.lists.hasValue() && !this.listService.lists.isLoading());
  protected readonly formOpen = signal(false);

  /**
   * The id of the list shown: the first until another is picked, a list just made, and the first again if the one
   * shown goes.
   */
  protected readonly shownId = linkedSignal<ItemList[], number | null>({
    source: this.lists,
    computation: (lists, previous) => {
      const before = previous?.source.map((l) => l.id) ?? [];
      const added = before.length ? lists.find((l) => !before.includes(l.id)) : undefined;
      return added?.id ?? lists.find((l) => l.id === previous?.value)?.id ?? lists[0]?.id ?? null;
    },
  });
  protected readonly shown = computed(() => this.lists().find((l) => l.id === this.shownId()) ?? null);

  constructor() {
    // Something may have been added on the big screen since they were last loaded
    this.listService.lists.reload();
  }

  protected onVisibility() {
    // Back from the shop, or another app: the list may have changed meanwhile
    if (document.visibilityState === 'visible') this.listService.lists.reload();
  }

  protected openCount(list: ItemList): number {
    return list.items.filter((i) => !i.done).length;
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

  protected async remove(list: ItemList) {
    const count = list.items.length;
    const sure = list.standard
      ? count > 0 &&
        (await this.confirm.ask({
          title: `Clear ${list.name}?`,
          message: `This takes all ${count} item${count === 1 ? '' : 's'} off the list, completed ones too.`,
          confirmLabel: 'Clear',
          danger: true,
        }))
      : await this.confirm.ask({
          title: `Delete ${list.name}?`,
          message: count
            ? `This deletes the list and its ${count} item${count === 1 ? '' : 's'}.`
            : 'This deletes the list.',
          confirmLabel: 'Delete',
          danger: true,
        });
    if (!sure) return;
    try {
      if (list.standard) await this.listService.clear(list);
      else await this.listService.remove(list);
    } catch (err) {
      this.fail(list.standard ? 'Could not clear the list' : 'Could not delete the list', err);
    }
  }

  private fail(title: string, err: unknown) {
    this.toast.show({ title, description: err instanceof Error ? err.message : undefined, kind: 'error' });
  }
}

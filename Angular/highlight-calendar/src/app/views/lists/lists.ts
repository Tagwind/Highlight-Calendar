import { Component, computed, inject, signal } from '@angular/core';
import { FloatingActionButton } from '../../base-components';
import { ListCard, ListFormDialog } from '../../complex';
import { ItemList, ListItem } from '../../models';
import { ConfirmService, ListService, ToastService } from '../../services';

/**
 * Every list side by side, Groceries and To-Dos first. The + button makes a new list. Deleting Groceries or To-Dos
 * only clears them; any other list is deleted with its items. Both ask first.
 */
@Component({
  imports: [FloatingActionButton, ListCard, ListFormDialog],
  selector: 'hl-lists',
  styleUrl: './lists.scss',
  templateUrl: './lists.html',
})
export class Lists {
  private readonly listService = inject(ListService);
  private readonly confirm = inject(ConfirmService);
  private readonly toast = inject(ToastService);

  protected readonly lists = this.listService.lists.value;
  protected readonly loaded = computed(() => this.listService.lists.hasValue() && !this.listService.lists.isLoading());
  protected readonly formOpen = signal(false);

  constructor() {
    // Something may have been added from another screen since they were last loaded
    this.listService.lists.reload();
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

import { inject, Injectable, resource } from '@angular/core';
import { CombineResult, ItemList, ListItem, NewListInput } from '../models';
import { ApiClient } from './api-client';
import { LiveUpdatesService } from './live-updates.service';

/** Puts open items newest first and done ones most recently ticked first, as the server sends them. */
function sortItems(items: ListItem[]): ListItem[] {
  const open = items.filter((i) => !i.done).sort((a, b) => b.id - a.id);
  const done = items
    .filter((i) => i.done)
    .sort((a, b) => (b.completed_at ?? '').localeCompare(a.completed_at ?? '') || b.id - a.id);
  return [...open, ...done];
}

@Injectable({ providedIn: 'root' })
export class ListService {
  private readonly api = inject(ApiClient);

  /** Every list with its items: Groceries and To-Dos first. */
  readonly lists = resource({
    loader: ({ abortSignal }) => this.api.get<ItemList[]>('/api/lists', { signal: abortSignal }),
    defaultValue: [],
  });

  constructor() {
    inject(LiveUpdatesService).on(['lists'], () => this.lists.reload());
  }

  async create(input: NewListInput): Promise<ItemList> {
    const list = await this.api.send<ItemList>('POST', '/api/lists', input);
    this.lists.set([...this.lists.value(), list]);
    return list;
  }

  /** Deletes a list the user made. */
  async remove(list: ItemList): Promise<void> {
    await this.api.send('DELETE', `/api/lists/${list.id}`);
    this.lists.set(this.lists.value().filter((l) => l.id !== list.id));
  }

  /** Takes every item off a list, done or not. */
  async clear(list: ItemList): Promise<void> {
    await this.api.send('DELETE', `/api/lists/${list.id}/items`);
    this.patchList(list.id, () => []);
  }

  async addItem(list: ItemList, text: string): Promise<void> {
    const item = await this.api.send<ListItem>('POST', `/api/lists/${list.id}/items`, { text });
    this.patchList(list.id, (items) => [item, ...items]);
  }

  /**
   * Adds several items (a recipe's ingredients), each combined with an open item that is the same thing: "1 cup milk"
   * onto "2 cups milk" makes "3 cups milk". Says how many were added as new items and how many were combined.
   */
  async addCombined(list: ItemList, texts: string[]): Promise<CombineResult> {
    const result = await this.api.send<CombineResult & { list: ItemList }>(
      'POST',
      `/api/lists/${list.id}/items/combine`,
      { items: texts },
    );
    this.lists.set(this.lists.value().map((l) => (l.id === list.id ? result.list : l)));
    return { added: result.added, combined: result.combined };
  }

  /**
   * Ticks an item off or puts it back. The list changes straight away, and goes back to how it was if the server
   * refuses.
   */
  async setDone(item: ListItem, done: boolean): Promise<void> {
    const optimistic = { ...item, done, completed_at: done ? new Date().toISOString() : null };
    this.patchItem(optimistic);
    try {
      this.patchItem(await this.api.send<ListItem>('PATCH', `/api/lists/items/${item.id}`, { done }));
    } catch (err) {
      this.patchItem(item);
      throw err;
    }
  }

  private patchItem(item: ListItem) {
    this.patchList(item.list_id, (items) => items.map((i) => (i.id === item.id ? item : i)));
  }

  private patchList(listId: number, change: (items: ListItem[]) => ListItem[]) {
    this.lists.set(
      this.lists.value().map((l) => (l.id === listId ? { ...l, items: sortItems(change(l.items)) } : l)),
    );
  }
}

/** One thing on a list. Mirrors /api/lists. */
export interface ListItem {
  id: number;
  list_id: number;
  text: string;
  /** Ticked off. */
  done: boolean;
  /** ISO8601 UTC when it was ticked off; null while open. */
  completed_at: string | null;
}

/** A list and its items: open ones newest first, then done ones, most recently ticked first. */
export interface ItemList {
  id: number;
  name: string;
  /** #rrggbb */
  color: string;
  /** Groceries and To-Dos: always there, so deleting only clears them. */
  standard: boolean;
  items: ListItem[];
}

/** What POST /api/lists/:id/items/combine did: items made, and items that went into one already on the list. */
export interface CombineResult {
  added: number;
  combined: number;
}

/** Body for POST /api/lists. */
export interface NewListInput {
  name: string;
  color: string;
}

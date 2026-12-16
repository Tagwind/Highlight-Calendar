import {
  afterNextRender,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  Renderer2,
  signal,
  viewChild,
} from '@angular/core';
import { FloatingActionButton } from '../../base-components';
import { TaskCard, TaskCardOwner, TaskFormDialog } from '../../complex';
import { TaskItem, TaskList } from '../../models';
import { AppSettingsService, boardKey, ProfileService, TaskProfileFilter, TaskService } from '../../services';

/** The shared lists' places in the saved order of lists. No profile has these ids. */
const GRABS_ID = 0;
const HONEY_DO_ID = -1;

/** One list on the screen: a profile's, or one of the shared lists. */
interface BoardItem {
  /** The profile's id, GRABS_ID or HONEY_DO_ID. Also what is saved in the order. */
  id: number;
  owner: TaskCardOwner;
  list: TaskList;
}

/** How long the name is pressed before the lists can be moved. */
const LONG_PRESS_MS = 550;
/** A finger or mouse that moves more than this many pixels while pressing is scrolling or dragging, not pressing. */
const PRESS_SLOP = 10;
/** Dragging a list this close to either side of the screen scrolls the lists. */
const EDGE_PX = 72;
const SCROLL_SPEED = 16;
/** How long a dropped list takes to settle into its place (matches the CSS). */
const SETTLE_MS = 160;

/**
 * One card per profile, side by side, each with that person's chores for today.
 * Pressing and holding a name lets the lists be dragged into a different order, which is remembered.
 */
@Component({
  imports: [FloatingActionButton, TaskCard, TaskFormDialog],
  selector: 'hl-tasks',
  styleUrl: './tasks.scss',
  templateUrl: './tasks.html',
})
export class Tasks {
  private readonly appSettings = inject(AppSettingsService);
  private readonly renderer = inject(Renderer2);
  private readonly destroyRef = inject(DestroyRef);
  private readonly boardEl = viewChild.required<ElementRef<HTMLElement>>('boardEl');

  private readonly filter = inject(TaskProfileFilter);
  protected readonly profiles = inject(ProfileService).profiles.value;
  private readonly boards = inject(TaskService).boards;

  protected readonly formOpen = signal(false);
  /** The task being edited, or null when the form is making a new one. */
  protected readonly editId = signal<number | null>(null);

  private readonly boardByKey = computed(() => new Map(this.boards.value().map((b) => [boardKey(b), b])));

  /** The shared up for grabs list drawn as a card: no profile, so it has a name and a neutral color. */
  private readonly grabsOwner = computed<TaskCardOwner>(() => ({
    id: GRABS_ID,
    name: this.appSettings.upForGrabsName(),
    color: 'var(--accent)',
    icon: null,
  }));

  /** The honey do list drawn as a card, like the up for grabs list. */
  private readonly honeyOwner = computed<TaskCardOwner>(() => ({
    id: HONEY_DO_ID,
    name: this.appSettings.honeyDoName(),
    color: 'var(--accent)',
    icon: null,
  }));

  /**
   * Every list in the saved order: the profiles' and the shared ones. Ones not in the order yet (new profiles, or a
   * shared list before it was ever moved) go after, profiles first.
   */
  private readonly everyone = computed<BoardItem[]>(() => {
    const items: BoardItem[] = [
      ...this.profiles().map((p): BoardItem => ({ id: p.id, owner: p, list: 'profile' })),
      { id: GRABS_ID, owner: this.grabsOwner(), list: 'grabs' },
      { id: HONEY_DO_ID, owner: this.honeyOwner(), list: 'honey_do' },
    ];
    const rank = new Map(this.appSettings.taskBoardOrder().map((id, index) => [id, index]));
    return items.sort((a, b) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9));
  });

  /** A list is on the screen unless it is a profile turned off in the header's Filter, or a shared list while off. */
  private isShown(item: BoardItem): boolean {
    if (item.list === 'grabs') return this.appSettings.upForGrabs();
    if (item.list === 'honey_do') return this.appSettings.honeyDo();
    return this.filter.isVisible(item.id);
  }

  /** The lists on the screen, in order. */
  protected readonly ordered = computed(() =>
    this.appSettings.taskSettingsLoaded() ? this.everyone().filter((item) => this.isShown(item)) : [],
  );
  /** The saved order and hidden profiles are known, so the lists can be drawn. */
  protected readonly ready = this.appSettings.taskSettingsLoaded;

  protected boardFor(item: BoardItem) {
    return (
      this.boardByKey().get(boardKey({ list: item.list, profile_id: item.list === 'profile' ? item.id : null })) ?? null
    );
  }

  protected addTask() {
    this.editId.set(null);
    this.formOpen.set(true);
  }

  protected editTask(task: TaskItem) {
    this.editId.set(task.id);
    this.formOpen.set(true);
  }

  // ── Reordering ────────────────────────────────────────────────
  /** The lists can be dragged. */
  protected readonly reordering = signal(false);
  /** The profile whose list is being dragged. */
  protected readonly dragId = signal<number | null>(null);
  /** Where in the order the dragged list started. */
  private readonly dragFrom = signal(0);
  /** How far the dragged list is from its own place, sideways. */
  protected readonly dragX = signal(0);
  /** One list's width plus the gap: how far a list moves when it swaps places. */
  private readonly slotWidth = signal(1);
  /** The dragged list has been let go and is sliding into its place. */
  protected readonly settling = signal(false);
  /** Switches the slide animations off for a moment, so a list that has just moved doesn't slide again. */
  protected readonly instant = signal(false);

  /** Where the dragged list would land if it were dropped now. */
  private readonly dragTo = computed(() => {
    const last = this.ordered().length - 1;
    const to = this.dragFrom() + Math.round(this.dragX() / this.slotWidth());
    return Math.min(Math.max(to, 0), last);
  });

  /**
   * The sideways shift of a list while one is being dragged: the dragged list follows the pointer and the ones it
   * passes make room.
   */
  protected shift(index: number, profileId: number): string | null {
    if (this.dragId() === null) return null;
    if (profileId === this.dragId()) return `translateX(${this.dragX()}px)`;
    const from = this.dragFrom();
    const to = this.dragTo();
    const slot = this.slotWidth();
    if (from < to && index > from && index <= to) return `translateX(${-slot}px)`;
    if (to < from && index >= to && index < from) return `translateX(${slot}px)`;
    return null;
  }

  private press: { x: number; y: number; pointerId: number; card: HTMLElement; id: number; timer: number } | null =
    null;
  private startX = 0;
  private startScroll = 0;
  private pointerX = 0;
  private frame = 0;
  private timers = new Set<number>();

  constructor() {
    afterNextRender(() => {
      const board = this.boardEl().nativeElement;
      // One set of listeners for the whole board: pressing a name, then dragging a list
      const stop = [
        this.renderer.listen(board, 'pointerdown', (e: PointerEvent) => this.onDown(e)),
        this.renderer.listen(board, 'contextmenu', (e: Event) => this.onContextMenu(e)),
        this.renderer.listen('window', 'pointermove', (e: PointerEvent) => this.onMove(e)),
        this.renderer.listen('window', 'pointerup', () => this.onUp()),
        this.renderer.listen('window', 'pointercancel', () => this.cancelDrag()),
        this.renderer.listen('document', 'keydown', (e: KeyboardEvent) => {
          if (e.key === 'Escape') this.stopReordering();
        }),
      ];
      this.destroyRef.onDestroy(() => {
        stop.forEach((off) => off());
        this.cancelPress();
        cancelAnimationFrame(this.frame);
        this.timers.forEach((t) => clearTimeout(t));
      });
    });
  }

  protected stopReordering() {
    this.cancelPress();
    this.cancelDrag();
    this.reordering.set(false);
  }

  private onDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>('hl-task-card');
    const id = Number(card?.dataset['profileId']);
    if (!card || Number.isNaN(id)) return;

    if (this.reordering()) {
      this.beginDrag(card, id, e.pointerId, e.clientX);
    } else if (target.closest('[data-reorder-handle]')) {
      this.pointerX = e.clientX;
      this.press = {
        x: e.clientX,
        y: e.clientY,
        pointerId: e.pointerId,
        card,
        id,
        timer: window.setTimeout(() => this.onLongPress(), LONG_PRESS_MS),
      };
    }
  }

  private onContextMenu(e: Event) {
    // A long press on a touch screen would otherwise open the browser's menu
    if (this.reordering() || (e.target as HTMLElement).closest('[data-reorder-handle]')) e.preventDefault();
  }

  private onLongPress() {
    const press = this.press;
    this.press = null;
    if (!press) return;
    this.reordering.set(true);
    // The finger is still down, so the list can be dragged straight away
    this.beginDrag(press.card, press.id, press.pointerId, this.pointerX);
  }

  private cancelPress() {
    if (this.press) clearTimeout(this.press.timer);
    this.press = null;
  }

  private onMove(e: PointerEvent) {
    this.pointerX = e.clientX;
    if (this.press) {
      if (Math.hypot(e.clientX - this.press.x, e.clientY - this.press.y) > PRESS_SLOP) this.cancelPress();
      return;
    }
    if (this.dragId() !== null && !this.settling()) this.updateDrag();
  }

  private beginDrag(card: HTMLElement, id: number, pointerId: number, x: number) {
    const board = this.boardEl().nativeElement;
    const gap = parseFloat(getComputedStyle(board).columnGap) || 0;
    this.slotWidth.set(card.getBoundingClientRect().width + gap);
    this.dragFrom.set(this.ordered().findIndex((item) => item.id === id));
    this.dragX.set(0);
    this.settling.set(false);
    this.dragId.set(id);
    this.startX = x;
    this.pointerX = x;
    this.startScroll = board.scrollLeft;
    try {
      // Keep getting the pointer's moves even if it leaves the list
      card.setPointerCapture(pointerId);
    } catch {
      // The pointer is already gone; the drop that follows ends the drag
    }
    this.frame = requestAnimationFrame(() => this.tick());
  }

  /** Moves the dragged list to follow the pointer, including the distance the lists have scrolled. */
  private updateDrag() {
    const board = this.boardEl().nativeElement;
    const from = this.dragFrom();
    const slot = this.slotWidth();
    const last = this.ordered().length - 1;
    const raw = this.pointerX - this.startX + (board.scrollLeft - this.startScroll);
    this.dragX.set(Math.min(Math.max(raw, -from * slot), (last - from) * slot));
  }

  /** While dragging near an edge, scroll the lists that way. */
  private tick() {
    if (this.dragId() === null || this.settling()) return;
    const board = this.boardEl().nativeElement;
    const rect = board.getBoundingClientRect();
    if (this.pointerX < rect.left + EDGE_PX) board.scrollLeft -= SCROLL_SPEED;
    else if (this.pointerX > rect.right - EDGE_PX) board.scrollLeft += SCROLL_SPEED;
    this.updateDrag();
    this.frame = requestAnimationFrame(() => this.tick());
  }

  private onUp() {
    this.cancelPress();
    if (this.dragId() === null || this.settling()) return;
    cancelAnimationFrame(this.frame);
    // Slide into the chosen place, then make it the new order
    const from = this.dragFrom();
    const to = this.dragTo();
    this.settling.set(true);
    this.dragX.set((to - from) * this.slotWidth());
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      this.drop(from, to);
    }, SETTLE_MS);
    this.timers.add(timer);
  }

  private drop(from: number, to: number) {
    // Switch the slide animations off while the lists change places, or they would slide a second time
    this.instant.set(true);
    if (to !== from) {
      const shown = this.ordered().map((item) => item.id);
      const [moved] = shown.splice(from, 1);
      shown.splice(to, 0, moved);
      // Lists that are not on the screen keep their own places in the saved order; the shown ones fill the rest
      const all = this.everyone();
      const ids = all.map((item) => item.id);
      const slots = all.flatMap((item, index) => (this.isShown(item) ? [index] : []));
      slots.forEach((slot, k) => (ids[slot] = shown[k]));
      this.appSettings.setTaskBoardOrder(ids);
    }
    this.dragId.set(null);
    this.dragX.set(0);
    this.settling.set(false);
    requestAnimationFrame(() => requestAnimationFrame(() => this.instant.set(false)));
  }

  /** Lets go without changing the order. */
  private cancelDrag() {
    cancelAnimationFrame(this.frame);
    this.dragId.set(null);
    this.dragX.set(0);
    this.settling.set(false);
  }
}

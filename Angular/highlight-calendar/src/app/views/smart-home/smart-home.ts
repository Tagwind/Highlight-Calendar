import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { DropDown, DropDownOption, Toggle } from '../../base-components';
import { HouseMapView } from '../../complex';
import { HouseRoom, isActive, SmartHomeAction, SmartHomeState, SmartThing } from '../../models';
import { SmartHomeService, ToastService } from '../../services';

/** How often the screen asks Home Assistant how things are. */
export const REFRESH_MS = 5000;
/** How long the screen is "opening": the side windows unfold one after another while the map draws itself in. */
const OPENING_MS = 3500;

/** What a vacuum's state reads as. */
const VACUUM_STATES: Record<string, string> = {
  docked: 'Docked',
  cleaning: 'Cleaning',
  returning: 'Heading home',
  paused: 'Paused',
  idle: 'Idle',
  error: 'Needs help',
  unavailable: 'Unavailable',
};

/**
 * Smart Home: the house map (built from the vacuum's map) with the Home Assistant devices in each room, the vacuum,
 * who's home, and buttons for scripts, scenes and automations. The map's rooms are linked to Home Assistant areas;
 * a device shows in the room its area is.
 */
@Component({
  imports: [DropDown, HouseMapView, NgTemplateOutlet, RouterLink, Toggle],
  selector: 'hl-smart-home',
  styleUrl: './smart-home.scss',
  templateUrl: './smart-home.html',
})
export class SmartHome {
  protected readonly service = inject(SmartHomeService);
  private readonly toast = inject(ToastService);

  protected readonly connected = computed(() => this.service.settings.value().connected);
  protected readonly map = computed(() => this.service.map.value());
  protected readonly loading = computed(() => this.service.settings.isLoading() || this.service.map.isLoading());

  /** The house as last heard from Home Assistant (null until the first answer). */
  protected readonly state = signal<SmartHomeState | null>(null);
  /** Why the last ask failed, while it keeps failing. */
  protected readonly stateError = signal<string | null>(null);
  protected readonly building = signal(false);
  /** The screen has just opened: its windows unfold in turn (smart-home.scss). */
  protected readonly opening = signal(true);
  /** Devices with a request on its way, by entity id. */
  protected readonly busy = signal<ReadonlySet<string>>(new Set());

  protected readonly selectedId = signal<string | null>(null);
  protected readonly selected = computed<HouseRoom | null>(
    () => this.map()?.rooms.find((r) => r.id === this.selectedId()) ?? null,
  );
  /** The room the vacuum was sent to; forgotten once it's back. */
  protected readonly vacuumRoom = signal<string | null>(null);

  protected readonly vacuum = computed(() => {
    const vacuums = this.state()?.vacuums ?? [];
    return vacuums.find((v) => v.entity_id === this.map()?.vacuum) ?? vacuums[0] ?? null;
  });
  protected readonly vacuumState = computed(() => {
    const v = this.vacuum();
    return v ? (VACUUM_STATES[v.state] ?? v.state) : '';
  });
  protected readonly vacuumBusy = computed(() => ['cleaning', 'returning'].includes(this.vacuum()?.state ?? ''));

  protected readonly areaOptions = computed<DropDownOption[]>(() => [
    { value: '', label: 'Not linked' },
    ...(this.state()?.areas ?? []).map((a) => ({ value: a.id, label: a.name })),
  ]);

  /** The devices in the chosen room. */
  protected readonly roomThings = computed(() => {
    const area = this.selected()?.area_id;
    return area ? (this.state()?.things ?? []).filter((t) => t.area_id === area) : [];
  });

  /** Rooms with something on: they glow. */
  protected readonly glowing = computed(() => {
    const on = new Set((this.state()?.things ?? []).filter(isActive).map((t) => t.area_id));
    return (this.map()?.rooms ?? []).filter((r) => r.area_id && on.has(r.area_id)).map((r) => r.id);
  });

  /** Devices whose area isn't a room on the map (another floor, or no area yet), grouped by area. */
  protected readonly elsewhere = computed(() => {
    const onMap = new Set((this.map()?.rooms ?? []).map((r) => r.area_id).filter(Boolean));
    const names = new Map((this.state()?.areas ?? []).map((a) => [a.id, a.name]));
    const groups = new Map<string, SmartThing[]>();
    for (const thing of this.state()?.things ?? []) {
      if (thing.area_id && onMap.has(thing.area_id)) continue;
      const name = (thing.area_id && names.get(thing.area_id)) || 'No room';
      groups.set(name, [...(groups.get(name) ?? []), thing]);
    }
    return [...groups].map(([area, things]) => ({ area, things })).sort((a, b) => sortLast(a.area, b.area));
  });

  constructor() {
    void this.refresh();
    const timer = setInterval(() => {
      if (!document.hidden && this.connected()) void this.refresh();
    }, REFRESH_MS);
    const opened = setTimeout(() => this.opening.set(false), OPENING_MS);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
      clearTimeout(opened);
    });
  }

  protected async refresh() {
    try {
      const state = await this.service.home();
      this.state.set(state);
      this.stateError.set(null);
      const v = state.vacuums.find((x) => x.entity_id === this.map()?.vacuum) ?? state.vacuums[0];
      if (v && v.state === 'docked') this.vacuumRoom.set(null);
    } catch (err) {
      this.stateError.set(err instanceof Error ? err.message : "Couldn't reach Home Assistant");
    }
  }

  protected async buildMap() {
    this.building.set(true);
    try {
      await this.service.buildMap();
      this.opening.set(true);
      setTimeout(() => this.opening.set(false), OPENING_MS);
      await this.refresh();
    } catch (err) {
      this.fail("Couldn't build the map", err);
    } finally {
      this.building.set(false);
    }
  }

  protected select(id: string) {
    this.selectedId.set(this.selectedId() === id ? null : id);
  }

  protected async linkRoom(room: HouseRoom, value: string | string[] | null) {
    if (typeof value !== 'string') return;
    try {
      await this.service.linkRoom(room.id, value || null);
    } catch (err) {
      this.fail("Couldn't link the room", err);
    }
  }

  protected isOn(thing: SmartThing) {
    return isActive(thing);
  }

  protected isBusy(entityId: string) {
    return this.busy().has(entityId);
  }

  /** Does something, then asks Home Assistant again so the screen shows how it went. */
  protected async act(action: SmartHomeAction, entityId: string, segment?: number) {
    this.busy.update((s) => new Set(s).add(entityId));
    try {
      await this.service.act(action, entityId, segment);
      // Optimistic: a toggled device flips straight away (the next refresh says how it really is)
      if (action === 'toggle') {
        this.state.update(
          (s) =>
            s && {
              ...s,
              things: s.things.map((t) =>
                t.entity_id === entityId ? { ...t, state: t.state === 'on' ? 'off' : 'on' } : t,
              ),
            },
        );
      }
      setTimeout(() => void this.refresh(), 800);
    } catch (err) {
      this.fail("Home Assistant didn't do that", err);
    } finally {
      this.busy.update((s) => {
        const next = new Set(s);
        next.delete(entityId);
        return next;
      });
    }
  }

  protected cleanRoom(room: HouseRoom) {
    const vacuum = this.vacuum();
    if (!vacuum) return;
    this.vacuumRoom.set(room.id);
    void this.act('vacuum_clean_room', vacuum.entity_id, room.segment);
    this.toast.show({ title: `${vacuum.name} is off to the ${room.name}`, kind: 'success' });
  }

  protected sensorValue(thing: SmartThing) {
    return thing.state === 'unavailable' ? 'Unavailable' : `${thing.state}${thing.detail ?? ''}`;
  }

  protected personState(state: string) {
    return state === 'home' ? 'Home' : state === 'not_home' ? 'Away' : state;
  }

  private fail(title: string, err: unknown) {
    this.toast.show({ title, description: err instanceof Error ? err.message : undefined, kind: 'error' });
  }
}

/** "No room" goes last; the rest by name. */
function sortLast(a: string, b: string) {
  if (a === 'No room') return 1;
  if (b === 'No room') return -1;
  return a.localeCompare(b);
}

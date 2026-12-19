/** The Smart Home settings (GET/PATCH /api/settings/smart-home). */
export interface SmartHomeSettings {
  /** The Smart Home screen as a whole: off (the default) hides it from the side nav and keeps it from being opened. */
  enabled: boolean;
  /** Home Assistant's address, e.g. http://homeassistant.local:8123 (kept after disconnecting). Empty until set. */
  url: string;
  /** Signed in to Home Assistant: the server holds a token of its own (it never comes to the browser). */
  connected: boolean;
  /** The Home Assistant user who signed in, while connected. */
  user: string;
  /** The home's name in Home Assistant, while connected. */
  home: string;
}

/** The address suggested before one has been used: where a new Home Assistant install answers. */
export const DEFAULT_HOME_ASSISTANT_URL = 'http://homeassistant.local:8123';

/** A room on the house map: one of the vacuum's rooms ("segments"), and the Home Assistant area it is. */
export interface HouseRoom {
  /** Its character in HouseMap.tiles. */
  id: string;
  /** The vacuum's number for it (for "Send Rocky here"). */
  segment: number;
  name: string;
  /** The Home Assistant area it is, whose devices show in it. Null until linked. */
  area_id: string | null;
}

/** The house as a tile grid, built from the vacuum's map (GET /api/smart-home/map, VanillaJs/house_map.py). */
export interface HouseMap {
  width: number;
  height: number;
  /**
   * One string per row, one character per tile: ' ' outside, '#' wall or furniture, anything else a room's id.
   */
  tiles: string[];
  rooms: HouseRoom[];
  /** The tile the vacuum's dock is on, or null when it wasn't on the map. */
  dock: [number, number] | null;
  /** The vacuum the map came from, e.g. vacuum.rocky. */
  vacuum: string;
  /** The vacuum's name for the floor, e.g. "Main Floor". */
  floor: string;
}

export type SmartThingDomain = 'light' | 'switch' | 'fan' | 'input_boolean' | 'media_player' | 'sensor' | 'vacuum';

/** A device on the Smart Home screen (one Home Assistant entity). */
export interface SmartThing {
  entity_id: string;
  name: string;
  domain: SmartThingDomain;
  /** Home Assistant's state: 'on', 'off', 'playing', 'docked', '21.5', 'unavailable'… */
  state: string;
  area_id: string | null;
  /** A media player's title, or a sensor's unit. */
  detail?: string;
  /** A sensor's kind: 'temperature' or 'humidity'. */
  kind?: string;
}

/** A script, scene or automation, for the Actions buttons. */
export interface SmartAction {
  entity_id: string;
  name: string;
  domain: 'script' | 'scene' | 'automation';
}

export interface SmartPerson {
  entity_id: string;
  name: string;
  /** 'home', 'not_home', or the name of a zone. */
  state: string;
}

/** The house right now (GET /api/smart-home/home). */
export interface SmartHomeState {
  areas: { id: string; name: string }[];
  people: SmartPerson[];
  vacuums: SmartThing[];
  things: SmartThing[];
  actions: SmartAction[];
}

/** What the screen may ask Home Assistant to do (POST /api/smart-home/action). */
export type SmartHomeAction =
  | 'toggle'
  | 'play_pause'
  | 'run'
  | 'vacuum_start'
  | 'vacuum_pause'
  | 'vacuum_dock'
  | 'vacuum_locate'
  | 'vacuum_clean_room';

/** Devices that count as "on" (a room with one glows on the map). */
export function isActive(thing: SmartThing): boolean {
  return thing.state === 'on' || thing.state === 'playing';
}

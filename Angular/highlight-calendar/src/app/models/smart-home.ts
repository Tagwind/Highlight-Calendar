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

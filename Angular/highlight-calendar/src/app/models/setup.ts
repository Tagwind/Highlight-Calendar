/** First-run setup, as /api/settings/setup gives it. */
export interface SetupStatus {
  /** The setup wizard was finished or skipped (or the calendar was in use before it existed). */
  complete: boolean;
  /** This browser runs on the calendar's own machine: the wall display. */
  on_server: boolean;
  /**
   * ...and that machine is the installed calendar (the Pi's own screen, the kiosk), not a PC running it for
   * development: things only a phone or a computer can do (adding a photo) are left out.
   */
  wall_display?: boolean;
  /** Where other devices on the home network open the app: the .local name first, then the IP address. */
  addresses: string[];
}

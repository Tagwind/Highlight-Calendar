/**
 * Runs before every spec file (angular.json test.options.setupFiles). jsdom lacks a few things the app uses, and
 * there is no backend in tests, so this fills them in with harmless defaults. A spec that needs real answers stubs
 * fetch itself with vi.stubGlobal('fetch', …); vi.unstubAllGlobals() puts this default back.
 */

// The theme service and the phone check ask the browser about the screen
if (!window.matchMedia) {
  window.matchMedia = (query: string): MediaQueryList =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// The calendar grid measures itself
globalThis.ResizeObserver ??= class {
  observe = () => undefined;
  unobserve = () => undefined;
  disconnect = () => undefined;
};

/** What the settings endpoints answer on a fresh install, for the ones read without checking each field. */
const SETTINGS: Record<string, unknown> = {
  '/api/settings/calendar-name': { name: '' },
  '/api/settings/time': { time_zone: '', time_format: '12' },
  '/api/settings/weather': { enabled: false, units: 'imperial', location: null },
};

/**
 * No backend: icons are empty SVGs, settings are a fresh install's, and every other API call answers an empty
 * list, which every list-loading resource accepts. Screens then show their empty state instead of failing with
 * "Couldn't reach the calendar server".
 */
globalThis.fetch = (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('icons/')) return Promise.resolve(new Response('<svg></svg>'));
  const path = url.split('?')[0];
  const body = SETTINGS[path] ?? (path.startsWith('/api/settings/') ? {} : []);
  return Promise.resolve(
    new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }),
  );
};

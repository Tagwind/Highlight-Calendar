import {
  ApplicationConfig,
  ErrorHandler,
  inject,
  provideAppInitializer,
  provideBrowserGlobalErrorListeners,
} from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { AppErrorHandler } from './services/app-error-handler';
import { LiveUpdatesService } from './services/live-updates.service';
import { SetupService } from './services/setup.service';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Shows uncaught errors on screen and in the notification center, as well as logging them
    { provide: ErrorHandler, useClass: AppErrorHandler },
    provideRouter(routes),
    // Changes made on other screens show up here within a second
    provideAppInitializer(() => inject(LiveUpdatesService).start()),
    // A new install opens the setup wizard instead of Home (app.routes.ts), so that is known before the first page
    provideAppInitializer(() =>
      inject(SetupService)
        .load()
        .then(() => undefined),
    ),
  ],
};

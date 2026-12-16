import { ApplicationConfig, ErrorHandler, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter } from '@angular/router';
import { routes } from './app.routes';
import { AppErrorHandler } from './services/app-error-handler';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Shows uncaught errors on screen and in the notification center, as well as logging them
    { provide: ErrorHandler, useClass: AppErrorHandler },
    provideRouter(routes),
  ],
};

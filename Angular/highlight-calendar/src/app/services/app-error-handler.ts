import { ErrorHandler, inject, Injectable } from '@angular/core';
import { ErrorReporter } from './error-reporter.service';

/**
 * Angular's last stop for errors nothing caught (with provideBrowserGlobalErrorListeners, also stray promise
 * rejections). They are still logged to the console as before, and now shown to the user too, so a broken screen
 * doesn't just sit there looking fine. Errors already shown (a failed request, see ApiClient) aren't shown twice.
 */
@Injectable()
export class AppErrorHandler extends ErrorHandler {
  private readonly reporter = inject(ErrorReporter);

  override handleError(error: unknown) {
    super.handleError(error);
    try {
      this.reporter.unexpected(error);
    } catch {
      // Reporting must never throw from here, or Angular would come straight back with that error
    }
  }
}

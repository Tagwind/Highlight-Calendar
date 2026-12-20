import { inject, Injectable } from '@angular/core';
import { ErrorReporter } from './error-reporter.service';
import { CLIENT_ID } from './live-updates.service';

/** A request to the backend that failed. `status` is the HTTP status, or 0 when the server couldn't be reached. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Already shown to the user (a toast and the notification center), so catching code needn't show it again. */
    readonly reported: boolean,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/**
 * Every request to the Flask backend goes through here. Answers come back as parsed JSON; failures are thrown as
 * ApiError carrying the server's {"error": "..."} message.
 *
 * Failures the user can't fix are reported straight away (see ErrorReporter): the server can't be reached, or it
 * answered 5xx. A 4xx is a message about the request itself ("end must be after start"), so it is left to the
 * caller, which knows where to show it, e.g. in the form that sent it. A request cancelled with an AbortSignal is
 * rethrown as it is, and not reported.
 */
@Injectable({ providedIn: 'root' })
export class ApiClient {
  private readonly reporter = inject(ErrorReporter);

  get<T>(url: string, init?: RequestInit): Promise<T> {
    return this.request<T>(url, init);
  }

  /** Sends `body` as JSON (when given). */
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, body?: unknown, init?: RequestInit): Promise<T> {
    return this.request<T>(url, {
      ...init,
      method,
      headers: body === undefined ? init?.headers : { 'Content-Type': 'application/json', ...init?.headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async request<T>(url: string, init?: RequestInit): Promise<T> {
    const what = `${init?.method ?? 'GET'} ${url.split('?')[0]}`;
    // Says which tab sent it, so the live update about this change can be skipped here (live-updates.service.ts)
    const headers = new Headers(init?.headers);
    headers.set('X-Client-Id', CLIENT_ID);
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers });
    } catch (err) {
      if (init?.signal?.aborted) throw err;
      this.reporter.serverUnreachable();
      throw new ApiError("Couldn't reach the calendar server", 0, true);
    }
    // A proxy in front of Flask answers 502-504 when Flask itself is down
    if (res.status >= 502 && res.status <= 504) {
      this.reporter.serverUnreachable();
      throw new ApiError("Couldn't reach the calendar server", res.status, true);
    }
    this.reporter.serverReachable();

    const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const message = (body as { error?: unknown } | null)?.error;
      const text = typeof message === 'string' && message ? message : `Request failed (${res.status})`;
      const serverFault = res.status >= 500;
      if (serverFault) this.reporter.serverError(what, text);
      throw new ApiError(text, res.status, serverFault);
    }
    return body as T;
  }
}

import { inject, Injectable } from '@angular/core';
import { AiSettings, AiSettingsChanges, ConnectionTest } from '../models/ai-settings';
import { ApiClient } from './api-client';

/** Settings › AI & email: where Ollama and Hermes are, and Hermes' route secrets. */
@Injectable({ providedIn: 'root' })
export class AiSettingsService {
  private readonly api = inject(ApiClient);

  get(): Promise<AiSettings> {
    return this.api.get<AiSettings>('/api/settings/ai');
  }

  save(changes: AiSettingsChanges): Promise<AiSettings> {
    return this.api.send<AiSettings>('PATCH', '/api/settings/ai', changes);
  }

  /** Whether Ollama answers and has the model. Empty values test what is saved. */
  testOllama(url = '', model = ''): Promise<ConnectionTest> {
    return this.api.send<ConnectionTest>('POST', '/api/settings/ai/test-ollama', { url, model });
  }

  /** Whether Hermes' webhook listener answers. An empty address tests the saved one. */
  testHermes(url = ''): Promise<ConnectionTest> {
    return this.api.send<ConnectionTest>('POST', '/api/settings/ai/test-hermes', { url });
  }

  /** Has Hermes email a test to `to` with the saved secret: the one check that the secret is right. */
  testEmail(to: string): Promise<ConnectionTest> {
    return this.api.send<ConnectionTest>('POST', '/api/settings/ai/test-email', { to });
  }
}

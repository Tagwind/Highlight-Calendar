/** Where a setting's value comes from: saved in Settings, the server's .env file, or the built-in default. */
export type SettingSource = 'settings' | 'env' | 'default';

/** Settings › AI & email: the addresses the server talks to, from /api/settings/ai. Secrets never come back. */
export interface AiSettings {
  /** Ollama, which reads photos and flyers for events. */
  ollama_url: string;
  ollama_url_source: SettingSource;
  ollama_model: string;
  ollama_model_source: SettingSource;
  /** Hermes' webhook listener, which sends email and plans meals; '' when there is none. */
  hermes_url: string;
  hermes_url_source: SettingSource;
  email_secret_set: boolean;
  email_secret_source: SettingSource;
  meal_plan_secret_set: boolean;
  meal_plan_secret_source: SettingSource;
  /** Hermes' address and the email route's secret are both set, so the app can send email. */
  email_ready: boolean;
  /** ... and the Plan with AI route's. */
  meal_plan_ready: boolean;
}

/** What can be saved: an empty value removes the saved one, so .env (or the default) is used again. */
export interface AiSettingsChanges {
  ollama_url?: string;
  ollama_model?: string;
  hermes_url?: string;
  hermes_email_secret?: string;
  hermes_meal_plan_secret?: string;
}

/** A connection test's answer, in words for people. */
export interface ConnectionTest {
  ok: boolean;
  message: string;
}

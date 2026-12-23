import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AiSettings } from '../../../models';
import { AiPanel } from './ai-panel';

describe('AiPanel', () => {
  let fixture: ComponentFixture<AiPanel>;
  let saved: AiSettings;
  let calls: { method: string; url: string; body: unknown }[];
  let changed: AiSettings[];

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
    await fixture.whenStable();
  };
  const input = (id: string) => el().querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (id: string, value: string) => {
    input(id).value = value;
    input(id).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.trim() === text)!;
  const status = (id: string) => el().querySelector(`#${id}-status`)!.textContent!.trim();

  beforeEach(async () => {
    // Set up the old way, in .env: Ollama and Hermes' address, the email secret but not the meal plan one
    saved = {
      ollama_url: 'http://pc:11434',
      ollama_url_source: 'env',
      ollama_model: 'qwen3.5:9b',
      ollama_model_source: 'default',
      ai_speed: 'fast',
      hermes_url: 'http://pc:8644',
      hermes_url_source: 'env',
      email_secret_set: true,
      email_secret_source: 'env',
      meal_plan_secret_set: false,
      meal_plan_secret_source: 'default',
      email_ready: true,
      meal_plan_ready: false,
    };
    calls = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(init.body as string) : null;
      calls.push({ method, url, body });
      if (url === '/api/settings/ai' && method === 'PATCH') {
        if (body.ollama_url === 'nope nope') {
          return Response.json(
            { error: 'The Ollama address should be an address like http://192.168.1.20:11434' },
            {
              status: 400,
            },
          );
        }
        if ('ollama_url' in body)
          saved = { ...saved, ollama_url: `http://${body.ollama_url}`, ollama_url_source: 'settings' };
        if ('ai_speed' in body) saved = { ...saved, ai_speed: body.ai_speed };
        if ('hermes_meal_plan_secret' in body) {
          const set = !!body.hermes_meal_plan_secret;
          saved = { ...saved, meal_plan_secret_set: set, meal_plan_secret_source: set ? 'settings' : 'default' };
          saved.meal_plan_ready = set;
        }
      }
      if (url === '/api/settings/ai/test-ollama') return Response.json({ ok: true, message: 'Ollama is there.' });
      if (url === '/api/settings/ai/test-email') {
        return Response.json(
          body.to === 'grownup@example.com'
            ? { ok: true, message: 'Hermes took the email for grownup@example.com.' }
            : { ok: false, message: 'Hermes refused the request: check its address and the email secret' },
        );
      }
      if (url === '/api/settings/ai/test-hermes')
        return Response.json({ ok: false, message: "Couldn't reach Hermes." });
      return Response.json(saved);
    });
    await TestBed.configureTestingModule({ imports: [AiPanel] }).compileComponents();
    fixture = TestBed.createComponent(AiPanel);
    changed = [];
    fixture.componentInstance.changed.subscribe((s) => changed.push(s));
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('saves that the AI computer has no graphics card, and opens the setup wizard', async () => {
    (el().querySelector('[role="switch"][aria-label="The AI computer has no graphics card"]') as HTMLElement).click();
    await settle();
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ ai_speed: 'slow' });
    expect(changed.at(-1)?.ai_speed).toBe('slow');

    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
    (
      [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Set up again') as HTMLElement
    ).click();
    await settle();
    expect(el().querySelector('hl-ai-setup-wizard')).not.toBeNull();
  });

  it('offers to set the AI up, or to set it up again once it has an address', async () => {
    const intro = () => el().querySelector('.setup-ai p')!.textContent!;
    expect(intro()).toContain('The AI is set up');
    expect(button('Set up again')).toBeTruthy();

    saved = {
      ...saved,
      ollama_url: 'http://localhost:11434',
      ollama_url_source: 'default',
      hermes_url: '',
      hermes_url_source: 'default',
    };
    fixture = TestBed.createComponent(AiPanel);
    await settle();
    expect(intro()).toContain('The AI runs on a computer in your home');
    expect(button('Set up the AI')).toBeTruthy();
  });

  it('leaves the boxes empty for values from .env or the default, and says where they come from', () => {
    expect(input('ai-ollama-url').value).toBe('');
    expect(input('ai-ollama-url').placeholder).toBe('http://pc:11434');
    expect(status('ai-ollama-url')).toBe("Using http://pc:11434 from the server's .env file");
    expect(status('ai-ollama-model')).toBe('Using the default, qwen3.5:9b');
    expect(status('ai-email-secret')).toBe("Set in the server's .env file");
    expect(status('ai-plan-secret')).toBe('Not set');
    // A secret from .env can't be removed here
    expect(button('Remove')).toBeUndefined();
  });

  it('saves a typed address before testing it, and shows what the test found', async () => {
    type('ai-ollama-url', 'gpu-pc:11434');
    button('Test Ollama').click();
    await settle();
    expect(calls.filter((c) => c.method !== 'GET').map((c) => [c.url, c.body])).toEqual([
      ['/api/settings/ai', { ollama_url: 'gpu-pc:11434' }],
      ['/api/settings/ai/test-ollama', { url: '', model: '' }],
    ]);
    // The box shows the address as the server keeps it
    expect(input('ai-ollama-url').value).toBe('http://gpu-pc:11434');
    expect(el().textContent).toContain('Ollama is there.');
    expect(changed.length).toBe(1);
  });

  it("shows the server's reason under a box it won't take, and doesn't test", async () => {
    type('ai-ollama-url', 'nope nope');
    button('Test Ollama').click();
    await settle();
    expect(status('ai-ollama-url')).toContain('should be an address like');
    expect(calls.some((c) => c.url.includes('test-ollama'))).toBe(false);
  });

  it('marks a failed test as one', async () => {
    button('Test Hermes').click();
    await settle();
    const result = el().querySelector('.test-result')!;
    expect(result.textContent).toContain("Couldn't reach Hermes.");
    expect(result.classList).toContain('test-result--failed');
  });

  it('saves a secret with its button, empties the box, and can remove it again', async () => {
    expect(button('Save secret')?.disabled).toBe(true);
    type('ai-plan-secret', ' s3cret ');
    const saveButtons = Array.from(el().querySelectorAll<HTMLButtonElement>('button')).filter(
      (b) => b.textContent!.trim() === 'Save secret',
    );
    saveButtons[1].click();
    await settle();
    expect(calls.at(-1)!.body).toEqual({ hermes_meal_plan_secret: 's3cret' });
    expect(input('ai-plan-secret').value).toBe('');
    expect(status('ai-plan-secret')).toBe('Saved');
    expect(changed.at(-1)!.meal_plan_ready).toBe(true);

    button('Remove').click();
    await settle();
    expect(calls.at(-1)!.body).toEqual({ hermes_meal_plan_secret: '' });
    expect(status('ai-plan-secret')).toBe('Not set');
  });

  it('sends a test email, saving a secret typed just before', async () => {
    expect(button('Send a test email').disabled).toBe(true); // no address yet
    type('ai-email-secret', 'new-secret');
    type('ai-test-email', 'grownup@example.com');
    button('Send a test email').click();
    await settle();
    const sent = calls.filter((c) => c.method === 'PATCH' || c.url.endsWith('/test-email')).map((c) => c.body);
    expect(sent).toEqual([{ hermes_email_secret: 'new-secret' }, { to: 'grownup@example.com' }]);
    expect(el().textContent).toContain('Hermes took the email for grownup@example.com');
    expect(input('ai-email-secret').value).toBe('');
  });

  it('shows why the test email was refused', async () => {
    type('ai-test-email', 'someone@example.com');
    button('Send a test email').click();
    await settle();
    expect(el().querySelector('.test-result--failed')!.textContent).toContain('check its address and the email secret');
  });
});

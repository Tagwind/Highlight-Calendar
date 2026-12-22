import { ComponentFixture, TestBed } from '@angular/core/testing';
import { AiSetupWizard } from './ai-setup-wizard';

describe('AiSetupWizard', () => {
  let fixture: ComponentFixture<AiSetupWizard>;
  let calls: { url: string; method: string }[];
  let saved: Record<string, unknown>;

  const el = () => fixture.nativeElement as HTMLElement;
  const text = () => el().textContent!;
  const button = (label: string) =>
    [...el().querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement;
  const copied = (label: string) =>
    (el().querySelector(`hl-copy-field[ariaLabel="${label}"] input`) as HTMLInputElement | null)?.value;
  const command = () => copied('Setup command');

  async function settle() {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  }

  async function next() {
    button('Next').click();
    await settle();
  }

  beforeAll(() => {
    // jsdom has no modal dialogs
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true;
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.open = false;
    };
  });

  beforeEach(async () => {
    calls = [];
    saved = { ollama_url: 'http://localhost:11434', ollama_url_source: 'default', hermes_url: '', ai_speed: 'fast' };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ url, method });
      if (url === '/api/settings/setup')
        return Response.json({
          complete: true,
          on_server: false,
          addresses: ['http://highlight-calendar.local:5000', 'http://192.168.1.50:5000'],
        });
      if (url === '/api/settings/ai') return Response.json(saved);
      if (url === '/api/settings/ai/test-ollama')
        return Response.json({ ok: true, message: 'Ollama is there and has qwen3.5:4b.' });
      if (url === '/api/settings/ai/test-hermes')
        return Response.json({ ok: true, message: "Hermes' webhook listener answers." });
      return Response.json({});
    });
    await TestBed.configureTestingModule({ imports: [AiSetupWizard] }).compileComponents();
    fixture = TestBed.createComponent(AiSetupWizard);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('gives the command for the chosen computer, with the calendar address by IP', async () => {
    await next();
    expect(copied('Install command')).toContain('winget install -e --id Docker.DockerDesktop');
    await next();
    await next();
    expect(command()).toBe(
      'curl.exe -o setup_ai.py http://192.168.1.50:5000/api/settings/ai/setup-script; ' +
        'py setup_ai.py --calendar http://192.168.1.50:5000',
    );

    button('Back').click();
    button('Back').click();
    button('Back').click();
    await settle();
    (el().querySelectorAll('.choice')[1] as HTMLButtonElement).click();
    await settle();
    await next();
    expect(copied('Install Docker')).toContain('get.docker.com');
    await next();
    await next();
    expect(command()).toBe(
      'curl -o setup_ai.py http://192.168.1.50:5000/api/settings/ai/setup-script && ' +
        'python3 setup_ai.py --calendar http://192.168.1.50:5000',
    );
  });

  it('notices when the script has sent the settings, then checks them from the calendar', async () => {
    await next();
    await next();
    await next();
    expect(text()).toContain('Waiting for the script');

    saved = {
      ...saved,
      ollama_url: 'http://192.168.1.60:11434',
      ollama_url_source: 'settings',
      hermes_url: 'http://192.168.1.60:8644',
      ai_speed: 'slow',
    };
    await (fixture.componentInstance as unknown as { refresh(a: boolean): Promise<void> }).refresh(false);
    await settle();
    expect(text()).toContain('The script has filled in the calendar');

    await next();
    expect(text()).toContain('Ollama is there and has qwen3.5:4b.');
    expect(text()).toContain("Hermes' webhook listener answers.");
    expect(text()).toContain('a photo takes a few minutes');
    expect(text()).toContain('Send a test email');
    expect(calls.some((c) => c.url === '/api/settings/ai/test-hermes')).toBe(true);
  });
});

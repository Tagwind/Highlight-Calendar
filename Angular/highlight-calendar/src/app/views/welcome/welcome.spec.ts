import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { ConfirmService, LiveUpdatesService } from '../../services';
import { Welcome } from './welcome';

@Component({ template: '' })
class Stub {}

describe('Welcome', () => {
  let fixture: ComponentFixture<Welcome>;
  let complete: boolean;
  let puts: unknown[];
  let onSettings: () => void;

  const el = () => fixture.nativeElement as HTMLElement;
  const settle = async () => {
    for (let i = 0; i < 4; i++) {
      await new Promise((resolve) => setTimeout(resolve));
      fixture.detectChanges();
    }
  };
  const button = (text: string) =>
    Array.from(el().querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent!.includes(text))!;

  beforeEach(async () => {
    complete = false;
    puts = [];
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        puts.push(JSON.parse(init.body as string));
        complete = true;
      }
      return Response.json({
        complete,
        on_server: true,
        addresses: ['http://cal.local:5000', 'http://192.168.1.20:5000'],
      });
    });
    await TestBed.configureTestingModule({
      imports: [Welcome],
      providers: [provideRouter([{ path: '**', component: Stub }])],
    }).compileComponents();
    vi.spyOn(TestBed.inject(LiveUpdatesService), 'on').mockImplementation((_topics, reload) => {
      onSettings = reload;
    });
    fixture = TestBed.createComponent(Welcome);
    await settle();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('shows a QR code and the address that opens setup on a phone', () => {
    expect(el().querySelector('hl-qr-code svg')).toBeTruthy();
    expect(el().textContent).toContain('http://192.168.1.20:5000/setup');
  });

  it('moves on to Home by itself once setup is finished on the phone', async () => {
    const router = TestBed.inject(Router);
    onSettings(); // something else changed: still waiting
    await settle();
    expect(router.url).not.toBe('/home');
    complete = true;
    onSettings();
    await settle();
    expect(router.url).toBe('/home');
  });

  it('opens the wizard here, or skips setup after asking', async () => {
    const router = TestBed.inject(Router);
    button('Set up on this screen').click();
    await settle();
    expect(router.url).toBe('/setup');

    const confirm = TestBed.inject(ConfirmService);
    button('Skip setup').click();
    await settle();
    expect(confirm.pending()?.title).toBe('Skip setup?');
    confirm.settle(true);
    await settle();
    expect(puts).toEqual([{ complete: true }]);
    expect(router.url).toBe('/home');
  });
});

import { ComponentFixture, TestBed } from '@angular/core/testing';
import { encode } from 'uqr';
import { QrCode } from './qr-code';

describe('QrCode', () => {
  let fixture: ComponentFixture<QrCode>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({ imports: [QrCode] }).compileComponents();
    fixture = TestBed.createComponent(QrCode);
    fixture.componentRef.setInput('text', 'http://192.168.1.20:5000/setup');
    fixture.componentRef.setInput('label', 'Scan to set up');
    fixture.detectChanges();
  });

  it('draws every dark module of the code, with its label for screen readers', () => {
    const svg = (fixture.nativeElement as HTMLElement).querySelector('svg')!;
    const { data, size } = encode('http://192.168.1.20:5000/setup', { ecc: 'M', border: 4 });
    expect(svg.getAttribute('viewBox')).toBe(`0 0 ${size} ${size}`);
    expect(svg.getAttribute('aria-label')).toBe('Scan to set up');
    const drawn = svg.querySelector('path')!.getAttribute('d')!.match(/M/g)!.length;
    expect(drawn).toBe(data.flat().filter(Boolean).length);
  });
});

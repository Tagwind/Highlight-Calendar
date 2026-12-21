import { Component, computed, input } from '@angular/core';
import { encode } from 'uqr';

/**
 * A QR code for a short text such as an address, drawn as one SVG path. It scales to the size its parent gives it.
 *
 * <hl-qr-code text="http://192.168.1.20:5000/setup" label="QR code for the setup address" />
 */
@Component({
  selector: 'hl-qr-code',
  templateUrl: './qr-code.html',
  styleUrl: './qr-code.scss',
})
export class QrCode {
  text = input.required<string>();
  /** What a screen reader says for it. */
  label = input('QR code');

  protected readonly code = computed(() => {
    // M: still reads with 15% of it unclear (glare on a screen); a 4-module quiet zone, as the standard asks
    const { data, size } = encode(this.text(), { ecc: 'M', border: 4 });
    let path = '';
    data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) path += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { path, size };
  });
}

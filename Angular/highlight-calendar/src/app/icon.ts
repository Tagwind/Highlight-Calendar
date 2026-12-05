// icon.ts
import { Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';
import { IconService } from './services/icon.service';


@Component({
  selector: 'hl-icon',
  template: `<span [innerHTML]="svg()"></span>`,
  host: { '[style.--icon-size.px]': 'size()' },
})
export class Icon {
  name = input.required<string>();
  size = input(16);
  private icons = inject(IconService).icons;
  private sanitizer = inject(DomSanitizer);
  svg = computed(() => this.sanitizer.bypassSecurityTrustHtml(this.icons()[this.name()] ?? ''));
}
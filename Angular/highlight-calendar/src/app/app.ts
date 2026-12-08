import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { HeaderBar } from './complex/header-bar/header-bar';
import { ThemeService } from './services/theme.service';
import { ConfirmDialog } from './base-components/confirm-dialog/confirm-dialog';


@Component({
  imports: [RouterOutlet, RouterLink, RouterLinkActive, HeaderBar, ConfirmDialog],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private theme = inject(ThemeService);
}

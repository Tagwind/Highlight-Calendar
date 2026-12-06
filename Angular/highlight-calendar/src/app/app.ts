import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { HeaderBar } from './complex/header-bar/header-bar';
import { Calendar } from './views/calendar/calendar';
import { ThemeService } from './services/theme.service';


@Component({
  imports: [RouterOutlet, RouterLink, RouterLinkActive, HeaderBar],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private theme = inject(ThemeService);
}

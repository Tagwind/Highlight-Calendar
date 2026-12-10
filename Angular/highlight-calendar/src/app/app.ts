import { Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { filter, map } from 'rxjs';
import { HeaderBar } from './complex/header-bar/header-bar';
import { ThemeService } from './services/theme.service';
import { ConfirmDialog } from './base-components';

@Component({
  imports: [RouterOutlet, RouterLink, RouterLinkActive, HeaderBar, ConfirmDialog],
  selector: 'hl-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {
  private theme = inject(ThemeService);
  private router = inject(Router);

  /** True when the current route asks to fill the screen (route data `fullScreen`): hides the header bar. */
  protected fullScreen = toSignal(
    this.router.events.pipe(
      filter((e) => e instanceof NavigationEnd),
      map(() => {
        let route = this.router.routerState.snapshot.root;
        while (route.firstChild) route = route.firstChild;
        return route.data['fullScreen'] === true;
      }),
    ),
    { initialValue: false },
  );
}

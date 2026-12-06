import { Component, inject, signal } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { HeaderBar } from './complex/header-bar/header-bar';
import { Calendar } from './views/calendar/calendar';


@Component({
  imports: [RouterOutlet, HeaderBar, Calendar],
  selector: 'app-root',
  styleUrl: './app.scss',
  templateUrl: './app.html',
})
export class App {

}

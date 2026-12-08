import { Component, inject } from '@angular/core';
import { Button } from '../button/button';
import { Dialog } from '../dialog/dialog';
import { ConfirmService } from '../../services/confirm.service';

/** Mount once in the app shell; questions come from ConfirmService.ask(). */
@Component({
  selector: 'hl-confirm-dialog',
  imports: [Button, Dialog],
  templateUrl: './confirm-dialog.html',
  styleUrl: './confirm-dialog.scss',
})
export class ConfirmDialog {
  protected confirm = inject(ConfirmService);
}

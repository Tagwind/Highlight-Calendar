import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IconService, PendingEventsService } from '../../services';
import { PhotoEvents } from '../../complex/photo-events/photo-events';
import { Companion } from './companion';

/** Stands in for the photo flow, whose event form loads from the server as soon as it is shown. */
@Component({ selector: 'hl-photo-events', template: '' })
class FakePhotoEvents {
  readonly calls: string[] = [];
  scan() {
    this.calls.push('scan');
  }
  open() {
    this.calls.push('open');
  }
}

describe('Companion', () => {
  let component: Companion;
  let fixture: ComponentFixture<Companion>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      // The real one fetches icons/*.svg, which there is no server for in a test
      providers: [
        { provide: IconService, useValue: { icons: signal({}) } },
        {
          provide: PendingEventsService,
          useValue: { load: async () => undefined, count: () => 2, loaded: () => true, items: signal([]) },
        },
      ],
      imports: [Companion],
    })
      .overrideComponent(Companion, { remove: { imports: [PhotoEvents] }, add: { imports: [FakePhotoEvents] } })
      .compileComponents();

    fixture = TestBed.createComponent(Companion);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('says how many events are waiting', () => {
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('2 waiting');
  });
});

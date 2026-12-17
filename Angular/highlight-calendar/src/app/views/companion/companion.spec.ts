import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Companion } from './companion';

describe('Companion', () => {
  let component: Companion;
  let fixture: ComponentFixture<Companion>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [Companion],
    }).compileComponents();

    fixture = TestBed.createComponent(Companion);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

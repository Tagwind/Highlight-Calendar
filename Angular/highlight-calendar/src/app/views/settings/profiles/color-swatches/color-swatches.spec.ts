import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ColorSwatchesComponent } from './color-swatches';

describe('ColorSwatchesComponent', () => {
  let component: ColorSwatchesComponent;
  let fixture: ComponentFixture<ColorSwatchesComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ColorSwatchesComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(ColorSwatchesComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

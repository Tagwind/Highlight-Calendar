import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IconCarouselComponent } from './icon-carousel';

describe('IconCarousel', () => {
  let component: IconCarouselComponent;
  let fixture: ComponentFixture<IconCarouselComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IconCarouselComponent],
    }).compileComponents();

    fixture = TestBed.createComponent(IconCarouselComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

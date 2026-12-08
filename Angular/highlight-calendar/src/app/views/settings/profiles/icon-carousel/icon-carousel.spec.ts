import { ComponentFixture, TestBed } from '@angular/core/testing';
import { IconCarousel } from './icon-carousel';

describe('IconCarousel', () => {
  let component: IconCarousel;
  let fixture: ComponentFixture<IconCarousel>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IconCarousel],
    }).compileComponents();

    fixture = TestBed.createComponent(IconCarousel);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });
});

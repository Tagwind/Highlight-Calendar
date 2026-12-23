import { overlayOn } from './holiday-overlays';

describe('overlayOn', () => {
  it('is Christmas from Dec 1 to 26, then nothing until New Year', () => {
    expect(overlayOn(new Date(2026, 10, 30))).toBeNull();
    expect(overlayOn(new Date(2026, 11, 1))).toBe('christmas');
    expect(overlayOn(new Date(2026, 11, 26, 23, 59))).toBe('christmas');
    expect(overlayOn(new Date(2026, 11, 27))).toBeNull();
    expect(overlayOn(new Date(2026, 11, 30))).toBeNull();
  });

  it('is New Year on Dec 31 and Jan 1 only', () => {
    expect(overlayOn(new Date(2026, 11, 31))).toBe('new_year');
    expect(overlayOn(new Date(2027, 0, 1, 23, 59))).toBe('new_year');
    expect(overlayOn(new Date(2027, 0, 2))).toBeNull();
    expect(overlayOn(new Date(2027, 6, 4))).toBeNull();
  });
});

import { easter, OVERLAYS, overlayOn, thanksgiving } from './holiday-overlays';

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
    expect(overlayOn(new Date(2027, 0, 5))).toBeNull();
  });
});

describe('the holidays that move', () => {
  it('finds Easter Sunday and Thanksgiving', () => {
    expect(easter(2026)).toEqual(new Date(2026, 3, 5));
    expect(easter(2027)).toEqual(new Date(2027, 2, 28));
    expect(easter(2038)).toEqual(new Date(2038, 3, 25));
    expect(thanksgiving(2026)).toEqual(new Date(2026, 10, 26));
    expect(thanksgiving(2027)).toEqual(new Date(2027, 10, 25));
  });

  it('shows Easter and Thanksgiving for the week up to the day', () => {
    expect(overlayOn(new Date(2026, 2, 29))).not.toBe('easter');
    expect(overlayOn(new Date(2026, 2, 30))).toBe('easter');
    expect(overlayOn(new Date(2026, 3, 5, 22))).toBe('easter');
    expect(overlayOn(new Date(2026, 3, 6))).toBeNull();
    expect(overlayOn(new Date(2026, 10, 19))).toBeNull();
    expect(overlayOn(new Date(2026, 10, 20))).toBe('thanksgiving');
    expect(overlayOn(new Date(2026, 10, 26))).toBe('thanksgiving');
    expect(overlayOn(new Date(2026, 10, 27))).toBeNull();
  });

  it('shows the fixed ones on their days', () => {
    expect(overlayOn(new Date(2027, 1, 6))).toBeNull();
    expect(overlayOn(new Date(2027, 1, 14))).toBe('valentines');
    expect(overlayOn(new Date(2027, 2, 17))).toBe('st_patricks');
    expect(overlayOn(new Date(2027, 6, 4))).toBe('july_4');
    expect(overlayOn(new Date(2027, 9, 14))).toBeNull();
    expect(overlayOn(new Date(2027, 9, 31))).toBe('halloween');
  });

  it("gives next year's dates once this year's are past", () => {
    const easterInfo = OVERLAYS.find((o) => o.name === 'easter')!;
    expect(easterInfo.dates(new Date(2026, 0, 10))).toContain('5');
    expect(easterInfo.dates(new Date(2026, 5, 1))).toBe(easterInfo.dates(new Date(2027, 0, 10)));
  });
});

import { recipePicture } from './recipe-picture';

describe('recipePicture', () => {
  it('shows the kept copy first, then the web address, then nothing', () => {
    expect(recipePicture({ image_id: 7, image_url: 'https://site/x.jpg' })).toBe('/api/recipe-images/7');
    expect(recipePicture({ image_id: null, image_url: 'https://site/x.jpg' })).toBe('https://site/x.jpg');
    expect(recipePicture({ image_url: 'https://site/x.jpg' })).toBe('https://site/x.jpg');
    expect(recipePicture({ image_id: null, image_url: null })).toBeNull();
    expect(recipePicture(null)).toBeNull();
  });
});

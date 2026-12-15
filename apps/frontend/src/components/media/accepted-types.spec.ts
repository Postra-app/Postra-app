import {
  asMp4Name,
  expandTypes,
  isQuickTime,
  pickerAccept,
  UploadRefused,
} from '@gitroom/frontend/components/media/accepted-types';

describe('what the uploader takes', () => {
  it('lets an iPhone video through the picker where video is taken', () => {
    const accept = pickerAccept('image/*,video/mp4').split(',');
    expect(accept).toEqual(
      expect.arrayContaining(['image/jpeg', 'video/mp4', 'video/quicktime', '.mov'])
    );
    expect(pickerAccept('image/*')).not.toContain('video');
    expect(pickerAccept('image/*')).not.toContain('.mov');
  });

  // With a wildcard, or with no list at all, Safari may hand over the HEIC.
  it('names the image types, so that Safari converts HEIC photos', () => {
    expect(pickerAccept('image/*,video/mp4')).not.toContain('image/*');
    expect(pickerAccept('image/*,video/mp4')).not.toMatch(/hei[cf]/);
  });

  it('only sends QuickTime as it is when something transcodes it later', () => {
    expect(expandTypes('image/*,video/mp4')).not.toContain('video/quicktime');
    expect(expandTypes('video/mp4', true)).toContain('video/quicktime');
  });

  it('knows a .mov with no type, and leaves the rest alone', () => {
    const both = 'image/*,video/mp4';
    expect(isQuickTime({ name: 'IMG_1.MOV', type: 'video/quicktime' }, both)).toBe(true);
    expect(isQuickTime({ name: 'IMG_1.MOV', type: '' }, both)).toBe(true);
    expect(isQuickTime({ name: 'IMG_1.mov', type: 'application/octet-stream' }, both)).toBe(true);
    expect(isQuickTime({ name: 'clip.mp4', type: 'video/mp4' }, both)).toBe(false);
    expect(isQuickTime({ name: 'IMG_1.MOV', type: 'video/quicktime' }, 'image/*')).toBe(false);
  });

  it('renames the file to what it now is', () => {
    expect(asMp4Name('IMG_0001.MOV')).toBe('IMG_0001.mp4');
    expect(asMp4Name('clip')).toBe('clip.mp4');
  });

  it('carries its reason as the code', () => {
    expect(new UploadRefused('VIDEO_TOO_LARGE', 'x').name).toBe('VIDEO_TOO_LARGE');
  });
});

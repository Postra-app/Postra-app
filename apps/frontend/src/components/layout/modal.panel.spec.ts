import { modalPanelBackground } from './modal.panel';

// On an Android phone the text of "Add Channel" showed through "Before you
// connect Facebook", which opens on top of it.
describe('the panel of a window', () => {
  it('is solid when it opens on top of another window', () => {
    const classes = modalPanelBackground(true);
    expect(classes).toContain('bg-[rgb(15,23,42)]');
    expect(classes).not.toContain('rgba');
  });

  it('keeps the glass look when it is the only window', () => {
    const classes = modalPanelBackground(false);
    expect(classes).toContain('bg-[rgba(15,23,42,0.92)]');
    expect(classes).toContain('backdrop-blur-xl');
  });
});

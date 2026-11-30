/**
 * @jest-environment jsdom
 */
const show = jest.fn();
const fetchMock = jest.fn();
jest.mock('@gitroom/react/translation/get.transation.service.client', () => ({
  useT: () => (_key: string, text: string) => text,
}));
jest.mock('@gitroom/react/toaster/toaster', () => ({ useToaster: () => ({ show }) }));
jest.mock('@gitroom/react/helpers/variable.context', () => ({
  useVariables: () => ({ backendUrl: 'https://api.example' }),
}));
jest.mock('@gitroom/helpers/utils/custom.fetch', () => ({ useFetch: () => fetchMock }));
jest.mock('@gitroom/frontend/components/new-launch/store', () => ({
  useLaunchStore: (pick: any) => pick({ setActivateExitButton: jest.fn() }),
}));
jest.mock('@gitroom/frontend/components/layout/user.context', () => ({ useUser: () => ({}) }));

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { CreateThumbnail, MediaComponentInner } from './media.settings.component';

// In WebKit "Select This Frame" could run before the video had a
// decoded frame (the button appears on loadedmetadata). The canvas came out
// empty and Save Changes uploaded a file of no bytes.

const drawImage = jest.fn();
let canvasBytes = 'jpeg';

beforeEach(() => {
  jest.useFakeTimers();
  show.mockReset();
  fetchMock.mockReset();
  (URL as any).createObjectURL = () => 'blob:frame';
  drawImage.mockReset();
  canvasBytes = 'jpeg';
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(() => ({ drawImage }) as any);
  jest
    .spyOn(HTMLCanvasElement.prototype, 'toBlob')
    .mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      // A canvas with nothing drawn on it gives a blob of no bytes.
      cb(new Blob(drawImage.mock.calls.length && this.width ? [canvasBytes] : [], { type: 'image/jpeg' }));
    });
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

const setVideo = (video: HTMLVideoElement, state: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(state)) {
    Object.defineProperty(video, key, { configurable: true, get: () => value });
  }
};

const mount = () => {
  const onSelect = jest.fn();
  const view = render(
    <CreateThumbnail onSelect={onSelect} media={{ id: 'm1', name: 'clip.mp4', path: 'https://cdn.example/clip.mp4' }} />
  );
  const video = view.container.querySelector('video')!;
  // Metadata known, no frame decoded yet.
  setVideo(video, { duration: 2, readyState: 1, seeking: false, videoWidth: 0, videoHeight: 0, currentTime: 0.5 });
  fireEvent(video, new Event('loadedmetadata'));
  return { ...view, video, onSelect };
};

describe('picking a video frame as the thumbnail', () => {
  it('asks the browser to load the frames, not only the metadata', () => {
    const { video } = mount();
    expect(video.getAttribute('preload')).toBe('auto');
  });

  it('waits for a decoded frame before drawing it', async () => {
    const { video, onSelect, getByText } = mount();
    await act(async () => {
      fireEvent.click(getByText('Select This Frame'));
    });
    expect(drawImage).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    setVideo(video, { readyState: 2, videoWidth: 640, videoHeight: 360 });
    await act(async () => {
      fireEvent(video, new Event('loadeddata'));
    });
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 640, 360);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const [blob, timestamp] = onSelect.mock.calls[0];
    expect(blob.size).toBeGreaterThan(0);
    expect(timestamp).toBe(500);
    expect(show).not.toHaveBeenCalled();
  });

  it('keeps the time of the frame drawn, and the slider waits for the capture', async () => {
    const { video, onSelect, getByText, container } = mount();
    setVideo(video, { readyState: 4, videoWidth: 640, videoHeight: 360, currentTime: 1.2 });
    let finish: () => void = () => undefined;
    (HTMLCanvasElement.prototype.toBlob as jest.Mock).mockImplementation(function (cb: BlobCallback) {
      finish = () => cb(new Blob(['jpeg'], { type: 'image/jpeg' }));
    });
    await act(async () => {
      fireEvent.click(getByText('Select This Frame'));
    });
    expect(drawImage).toHaveBeenCalled();
    expect((container.querySelector('input[type=range]') as HTMLInputElement).disabled).toBe(true);
    // The video moves on while the image is being encoded.
    setVideo(video, { currentTime: 1.9 });
    await act(async () => finish());
    expect(onSelect.mock.calls[0][1]).toBe(1200);
  });

  it('says so, and keeps nothing, when no frame arrives', async () => {
    const { onSelect, getByText } = mount();
    await act(async () => {
      fireEvent.click(getByText('Select This Frame'));
    });
    await act(async () => {
      jest.advanceTimersByTime(15_000);
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith(expect.stringContaining('Could not take a frame'), 'warning');
    expect(getByText('Select This Frame')).toBeTruthy();
  });

  it('never hands over an empty image', async () => {
    const { video, onSelect, getByText } = mount();
    setVideo(video, { readyState: 4, videoWidth: 640, videoHeight: 360 });
    canvasBytes = '';
    await act(async () => {
      fireEvent.click(getByText('Select This Frame'));
    });
    expect(onSelect).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith(expect.stringContaining('Could not take a frame'), 'warning');
  });
});

describe('saving the picked thumbnail', () => {
  it('a refused upload keeps the dialog open and says so', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 400, json: async () => ({ message: 'Unsupported file type.' }) });
    const onSelect = jest.fn();
    const onClose = jest.fn();
    const { container, getByText } = render(
      <MediaComponentInner
        onClose={onClose}
        onSelect={onSelect}
        media={{ id: 'm1', name: 'clip.mp4', path: 'https://cdn.example/clip.mp4', thumbnail: '', alt: '' }}
      />
    );
    fireEvent.click(getByText('Create Thumbnail'));
    const video = container.querySelector('video')!;
    setVideo(video, { duration: 2, readyState: 4, seeking: false, videoWidth: 640, videoHeight: 360, currentTime: 1 });
    fireEvent(video, new Event('loadedmetadata'));
    await act(async () => {
      fireEvent.click(getByText('Select This Frame'));
    });
    await act(async () => {
      fireEvent.click(getByText('Save Changes'));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/media/upload-simple');
    expect(onSelect).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith('Image upload failed', 'warning');
    expect((getByText('Cancel') as HTMLButtonElement).disabled).toBe(false);
  });
});

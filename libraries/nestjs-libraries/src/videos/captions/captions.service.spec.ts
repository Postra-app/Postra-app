import { EventEmitter } from 'events';

// Each spawned tool answers like the real binary does for the clip under
// test: ffprobe prints one line per audio stream, and ffmpeg asked for the
// audio of a clip that has none exits 234 with "Output file does not contain
// any stream" (ffmpeg 8, reproduced on a silent MP4).
const spawnMock = jest.fn();
jest.mock('child_process', () => ({ spawn: (...args: unknown[]) => spawnMock(...args) }));
jest.mock('@gitroom/nestjs-libraries/upload/upload.factory', () => ({
  UploadFactory: { createStorage: () => ({}) },
}));

import { CaptionsService } from './captions.service';

const fakeProcess = (code: number, stdout = '', stderr = '') => {
  const proc = new EventEmitter() as EventEmitter & {
    stdout: EventEmitter;
    stderr: EventEmitter;
    kill: jest.Mock;
  };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.kill = jest.fn();
  setImmediate(() => {
    if (stdout) proc.stdout.emit('data', Buffer.from(stdout));
    if (stderr) proc.stderr.emit('data', Buffer.from(stderr));
    proc.emit('close', code);
  });
  return proc;
};

const clip = (audioStreams: string) => (tool: string) =>
  tool === 'ffprobe'
    ? fakeProcess(0, audioStreams)
    : audioStreams
    ? fakeProcess(0)
    : fakeProcess(
        234,
        '',
        '[out#0/mp3] Output file does not contain any stream\nError opening output files: Invalid argument'
      );

describe('CaptionsService.generateSrtFromVideoUrl', () => {
  const transcribeAudioToSrt = jest.fn();
  let service: CaptionsService;

  beforeEach(() => {
    spawnMock.mockReset();
    transcribeAudioToSrt.mockReset().mockResolvedValue('1\n00:00:00,000 --> 00:00:01,000\nHello\n');
    service = new CaptionsService({ transcribeAudioToSrt } as never);
    jest
      .spyOn(service as unknown as { downloadSource: () => Promise<void> }, 'downloadSource')
      .mockResolvedValue(undefined);
  });

  it('returns no captions for a clip without an audio stream instead of failing', async () => {
    spawnMock.mockImplementation(clip(''));

    await expect(service.generateSrtFromVideoUrl('https://cdn.example/clip.mp4')).resolves.toBe('');
    expect(transcribeAudioToSrt).not.toHaveBeenCalled();
    expect(spawnMock.mock.calls.map(([tool]) => tool)).toEqual(['ffprobe']);
  });

  it('extracts the audio and transcribes a clip that has sound', async () => {
    spawnMock.mockImplementation(clip('1\n'));

    await expect(service.generateSrtFromVideoUrl('https://cdn.example/clip.mp4', 'en', 'org-1')).resolves.toContain(
      'Hello'
    );
    expect(spawnMock.mock.calls.map(([tool]) => tool)).toEqual(['ffprobe', 'ffmpeg']);
    expect(transcribeAudioToSrt).toHaveBeenCalledWith(expect.stringMatching(/cap-audio-.*\.mp3$/), 'en', 'org-1');
  });

  it('still reports a real ffmpeg failure', async () => {
    spawnMock.mockImplementation((tool: string) =>
      tool === 'ffprobe' ? fakeProcess(0, '1\n') : fakeProcess(1, '', 'Invalid data found when processing input')
    );

    await expect(service.generateSrtFromVideoUrl('https://cdn.example/clip.mp4')).rejects.toThrow(
      /ffmpeg exit 1: Invalid data found/
    );
    expect(transcribeAudioToSrt).not.toHaveBeenCalled();
  });
});

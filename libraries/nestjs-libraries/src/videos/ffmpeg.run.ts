import { spawn } from 'child_process';
import pLimit from 'p-limit';

// ffmpeg runs on the same small box as the web servers: one at a time per
// process (pm2 runs several workers), so requests arriving together cannot
// take all its CPU and memory, and anything that runs away is killed.
export const ffmpegLimit = pLimit(1);
export const FFMPEG_TIMEOUT_MS = 5 * 60 * 1000;

export interface RunToolOptions {
  /**
   * Run at a lower priority, so the encode gives way to the requests the
   * servers are answering. For work nobody is waiting on in a request.
   */
  background?: boolean;
}

// Runs ffmpeg or ffprobe and resolves with what it printed on stdout.
export const runTool = (
  tool: 'ffmpeg' | 'ffprobe',
  args: string[],
  timeoutMs: number,
  options: RunToolOptions = {}
): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const lowered = options.background && process.platform !== 'win32';
    const proc = lowered
      ? spawn('nice', ['-n', '10', tool, ...args], { stdio: 'pipe' })
      : spawn(tool, args, { stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    const timeout = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`${tool} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-4000);
    });
    proc.on('error', (err) => {
      clearTimeout(timeout);
      reject(err);
    });
    proc.on('close', (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${tool} exit ${code}: ${stderr.slice(-500)}`));
    });
  });

export const runFfmpeg = (
  args: string[],
  timeoutMs = FFMPEG_TIMEOUT_MS,
  options: RunToolOptions = {}
): Promise<void> =>
  ffmpegLimit(() => runTool('ffmpeg', args, timeoutMs, options)).then((): void => undefined);

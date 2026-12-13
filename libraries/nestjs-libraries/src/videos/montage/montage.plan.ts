import { HttpException } from '@nestjs/common';

// One video put together from clips of the media library: the clips in the
// order given, each cut to the part asked for, an optional line of text over
// each, and an optional end card with the Brand Kit's logo and colours.
// Everything here is plain data in, plain data out: what is allowed, what
// each clip becomes and the ffmpeg arguments that make it. The service
// (montage.service.ts) runs them.
//
// ffmpeg is our own build (Dockerfile.dev) with only what the app uses. It
// has concat, scale, crop, pad, overlay, fade, libx264, aac and libass
// (`ass`), and no drawtext: text goes through an ASS file, as the burned-in
// captions do.

export const MONTAGE_LIMITS = {
  /** Clips in one video. */
  clips: 10,
  /** Length of the finished video, end card included. */
  seconds: 90,
  /** Shortest part of a clip worth showing. */
  minClipSeconds: 0.5,
  /** One line of text over a clip. */
  captionChars: 140,
  /** The line on the end card. */
  endCardChars: 80,
  endCardSeconds: { min: 1.5, max: 5, default: 2.5 },
  /** A source larger than this on either side is refused (8K, a mistake). */
  sourcePixels: 3840,
  /** Videos one workspace may put together in a day. */
  perDay: 20,
} as const;

export const MONTAGE_SIZES = {
  vertical: { width: 1080, height: 1920 },
  horizontal: { width: 1920, height: 1080 },
  square: { width: 1080, height: 1080 },
} as const;

export type MontageOutput = keyof typeof MONTAGE_SIZES;
export type MontageFit = 'cover' | 'contain';

export const MONTAGE_FPS = 30;

export interface MontageClipRequest {
  /** The clip's id in the media library. */
  id?: string;
  /** Or its address in the media library. */
  path?: string;
  /** Where the part to use starts, in seconds from the clip's start. */
  start?: number;
  /** Where it ends, in seconds from the clip's start. */
  end?: number;
  /** A line of text shown over this clip. */
  caption?: string;
}

export interface MontageRequest {
  clips: MontageClipRequest[];
  /** Left out: the shape of the first clip. */
  output?: MontageOutput;
  fit?: MontageFit;
  endCard?: { text?: string; seconds?: number };
}

export interface ClipProbe {
  /** Seconds. */
  duration: number;
  width: number;
  height: number;
  hasVideo: boolean;
  hasAudio: boolean;
  /** How the clip's colours are stored, where that is not plain from the file. */
  colour?: ClipColour;
}

/**
 * `other`: the file names primaries or a transfer that are not BT.709's - an
 * iPhone's HDR recording (HLG), a BT.2020 or SMPTE 170M clip. `untagged-hd`
 * and `untagged-sd`: a file that does not say, which players read by its size.
 */
export type ClipColour = 'other' | 'untagged-hd' | 'untagged-sd';

export interface MontageSegment {
  index: number;
  start: number;
  duration: number;
  hasAudio: boolean;
  colour?: ClipColour;
  caption?: string;
}

const refuse = (message: string, status = 400) => new HttpException(message, status);

const isSeconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** What can be said about a request before any file is looked at. */
export const checkMontageRequest = (request: MontageRequest) => {
  if (request?.output !== undefined && !MONTAGE_SIZES[request.output]) {
    throw refuse('The output must be vertical, horizontal or square.');
  }
  if (request.fit !== undefined && !['cover', 'contain'].includes(request.fit)) {
    throw refuse('The fit must be cover or contain.');
  }
  const clips = request.clips;
  if (!Array.isArray(clips) || clips.length === 0) {
    throw refuse('Name at least one clip from the media library.');
  }
  if (clips.length > MONTAGE_LIMITS.clips) {
    throw refuse(
      `A video can be put together from at most ${MONTAGE_LIMITS.clips} clips; ${clips.length} were given.`
    );
  }
  clips.forEach((clip, index) => {
    const n = index + 1;
    // The route takes plain JSON, so nothing here is yet what its type says.
    if (!clip || typeof clip !== 'object') {
      throw refuse(`Clip ${n} has no id and no address from the media library.`);
    }
    if (
      (clip.id !== undefined && typeof clip.id !== 'string') ||
      (clip.path !== undefined && typeof clip.path !== 'string')
    ) {
      throw refuse(`Clip ${n}: the id and the address must be text.`);
    }
    if (!clip.id && !clip.path) {
      throw refuse(`Clip ${n} has no id and no address from the media library.`);
    }
    if (clip.caption !== undefined && typeof clip.caption !== 'string') {
      throw refuse(`Clip ${n}: the text on the video must be text.`);
    }
    if (clip.start !== undefined && !isSeconds(clip.start)) {
      throw refuse(`Clip ${n}: the start must be a number of seconds, 0 or more.`);
    }
    if (clip.end !== undefined && !isSeconds(clip.end)) {
      throw refuse(`Clip ${n}: the end must be a number of seconds, 0 or more.`);
    }
    if (clip.start !== undefined && clip.end !== undefined && clip.end <= clip.start) {
      throw refuse(`Clip ${n}: the end must be after the start.`);
    }
    if ((clip.caption ?? '').trim().length > MONTAGE_LIMITS.captionChars) {
      throw refuse(
        `Clip ${n}: the text is longer than ${MONTAGE_LIMITS.captionChars} characters.`
      );
    }
  });
  const card = request.endCard;
  if (card !== undefined && (card === null || typeof card !== 'object')) {
    throw refuse('The end card must be an object, with a line of text or empty.');
  }
  if (card) {
    if (card.text !== undefined && typeof card.text !== 'string') {
      throw refuse("The end card's text must be text.");
    }
    if ((card.text ?? '').trim().length > MONTAGE_LIMITS.endCardChars) {
      throw refuse(
        `The end card's text is longer than ${MONTAGE_LIMITS.endCardChars} characters.`
      );
    }
    if (card.seconds !== undefined && !isSeconds(card.seconds)) {
      throw refuse("The end card's length must be a number of seconds.");
    }
  }
};

/**
 * The shape of the video when none was asked for: the first clip's own. The
 * assistant cannot see a clip, and "shorten this" must not turn a vertical
 * clip into a horizontal one with most of the picture cropped away.
 */
export const outputOf = (request: MontageRequest, probes: ClipProbe[]): MontageOutput => {
  if (request.output) return request.output;
  const first = probes[0];
  const ratio = first && first.height > 0 ? first.width / first.height : 0;
  if (ratio > 1.2) return 'horizontal';
  if (ratio > 0 && ratio < 0.84) return 'vertical';
  return ratio > 0 ? 'square' : 'vertical';
};

export const endCardSeconds = (request: MontageRequest): number => {
  if (!request.endCard) return 0;
  const { min, max, default: usual } = MONTAGE_LIMITS.endCardSeconds;
  const asked = request.endCard.seconds;
  return asked === undefined ? usual : Math.min(max, Math.max(min, asked));
};

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

/**
 * The part of each clip that goes in, once the clips' real lengths are
 * known. An end past the clip's own end is the clip's end; a start past it
 * is refused, and so is a video longer than the limit - with the numbers, so
 * the request can be sent again right.
 */
export const planSegments = (
  request: MontageRequest,
  probes: ClipProbe[]
): MontageSegment[] => {
  const segments = request.clips.map((clip, index) => {
    const n = index + 1;
    const probe = probes[index];
    if (!probe?.hasVideo || !(probe.duration > 0)) {
      throw refuse(`Clip ${n} is not a video.`);
    }
    if (Math.max(probe.width, probe.height) > MONTAGE_LIMITS.sourcePixels) {
      throw refuse(
        `Clip ${n} is ${probe.width}×${probe.height}; the largest a clip can be is ${MONTAGE_LIMITS.sourcePixels} pixels on its longer side.`
      );
    }
    const start = clip.start ?? 0;
    if (start >= probe.duration) {
      throw refuse(
        `Clip ${n} is ${round(probe.duration)} s long; it cannot start at ${start} s.`
      );
    }
    const end = Math.min(clip.end ?? probe.duration, probe.duration);
    const duration = round(end - start);
    if (duration < MONTAGE_LIMITS.minClipSeconds) {
      throw refuse(
        `Clip ${n}: the part to use is ${duration} s; the shortest is ${MONTAGE_LIMITS.minClipSeconds} s.`
      );
    }
    const caption = (clip.caption ?? '').trim();
    return {
      index,
      start: round(start),
      duration,
      hasAudio: probe.hasAudio,
      ...(probe.colour ? { colour: probe.colour } : {}),
      ...(caption ? { caption } : {}),
    };
  });
  const total = round(
    segments.reduce((sum, segment) => sum + segment.duration, 0) + endCardSeconds(request)
  );
  if (total > MONTAGE_LIMITS.seconds) {
    throw refuse(
      `The video would be ${total} s long; the longest is ${MONTAGE_LIMITS.seconds} s. Use shorter parts or fewer clips.`
    );
  }
  return segments;
};

export const montageSeconds = (request: MontageRequest, segments: MontageSegment[]) =>
  round(segments.reduce((sum, segment) => sum + segment.duration, 0) + endCardSeconds(request));

// ── Text (ASS) ───────────────────────────────────────────────────────────

/** `#rrggbb` as ASS writes a colour: &HAABBGGRR. */
export const assColour = (hex: string, fallback = '#ffffff') => {
  const value = /^#[0-9a-f]{6}$/i.test(hex || '') ? hex : fallback;
  const [r, g, b] = [1, 3, 5].map((at) => value.slice(at, at + 2).toUpperCase());
  return `&H00${b}${g}${r}`;
};

const HEX = /^#[0-9a-f]{6}$/i;

/** WCAG relative luminance of `#rrggbb`, 0 (black) to 1 (white). */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG contrast of two colours, 1 (the same) to 21 (black on white). */
export const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

export const CARD_DARK = '#0a0e1a';
export const CARD_LIGHT = '#ffffff';

/**
 * The colour of the end card's line. A Brand Kit's text colour is chosen for
 * its own page, not for the kit's second colour, which is the card's
 * background: white on light grey is a pair a kit can have. The kit's colour
 * is kept when it can be read on the background (3:1, the WCAG floor for
 * large text); otherwise the line is dark or white, whichever reads better.
 */
export const cardTextColour = (text: string, background: string) => {
  const ground = HEX.test(background || '') ? background : CARD_DARK;
  if (HEX.test(text || '') && contrast(text, ground) >= 3) return text;
  return contrast(CARD_DARK, ground) >= contrast(CARD_LIGHT, ground) ? CARD_DARK : CARD_LIGHT;
};

/** `#rrggbb` as ffmpeg's `color` source takes it. */
export const ffmpegColour = (hex: string, fallback = '#0a0e1a') =>
  `0x${(/^#[0-9a-f]{6}$/i.test(hex || '') ? hex : fallback).slice(1)}`;

// ASS reads `{...}` as an override block and `\N`, `\h` as line controls:
// a customer's text must show as written, never be run as one.
export const assText = (text: string) =>
  text
    .replace(/\\/g, '/')
    .replace(/[{}]/g, (bracket) => (bracket === '{' ? '(' : ')'))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\\N');

const assTime = (seconds: number) => {
  const cs = Math.round(seconds * 100);
  const h = Math.floor(cs / 360000);
  const m = Math.floor((cs % 360000) / 6000);
  const s = Math.floor((cs % 6000) / 100);
  const c = cs % 100;
  const two = (n: number) => String(n).padStart(2, '0');
  return `${h}:${two(m)}:${two(s)}.${two(c)}`;
};

const assDocument = (
  size: { width: number; height: number },
  style: string,
  dialogue: string
) =>
  [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${size.width}`,
    `PlayResY: ${size.height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    style,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    dialogue,
    '',
  ].join('\n');

// The font the image carries (fonts-dejavu-core comes with libass's
// fontconfig); elsewhere fontconfig picks its nearest.
const FONT = 'DejaVu Sans';

/**
 * One line of text over a clip for as long as the clip shows: white with a
 * dark outline, centred, above the strip where Reels, TikTok and Shorts put
 * their own buttons and caption.
 */
export const captionAss = (
  text: string,
  seconds: number,
  size: { width: number; height: number }
) => {
  const short = Math.min(size.width, size.height);
  const fontSize = Math.round(short * 0.058);
  const outline = Math.max(2, Math.round(short * 0.004));
  const side = Math.round(size.width * 0.08);
  const bottom = Math.round(size.height * (size.height > size.width ? 0.2 : 0.1));
  return assDocument(
    size,
    `Style: Caption,${FONT},${fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,${outline},1,2,${side},${side},${bottom},1`,
    `Dialogue: 0,${assTime(0)},${assTime(seconds)},Caption,,0,0,0,,${assText(text)}`
  );
};

/** Where the logo sits on the end card and how large it may be. */
export const endCardLogoBox = (size: { width: number; height: number }) => ({
  width: Math.round(size.width * 0.5),
  height: Math.round(size.height * 0.22),
});

/**
 * The end card's line, in the Brand Kit's text colour: under the logo when
 * there is one, in the middle of the card when there is not.
 */
export const endCardAss = (
  text: string,
  seconds: number,
  size: { width: number; height: number },
  textColour: string,
  withLogo: boolean
) => {
  const short = Math.min(size.width, size.height);
  const fontSize = Math.round(short * 0.06);
  const side = Math.round(size.width * 0.1);
  const y = Math.round(size.height * (withLogo ? 0.66 : 0.5));
  return assDocument(
    size,
    `Style: Card,${FONT},${fontSize},${assColour(textColour)},${assColour(textColour)},&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,${side},${side},0,1`,
    `Dialogue: 0,${assTime(0)},${assTime(seconds)},Card,,0,0,0,,{\\an5\\pos(${Math.round(size.width / 2)},${y})}${assText(text)}`
  );
};

// ── ffmpeg arguments ─────────────────────────────────────────────────────

// A path inside a filter graph: `\`, `:` and `'` mean something there.
const filterPath = (path: string) =>
  path.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");

// Every part is encoded the same way, so the parts join without another
// encode: 8-bit 4:2:0 H.264 and stereo AAC, which every platform and browser
// plays. One encoder thread: the web servers share the box's two cores.
const VIDEO_OUT = [
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-crf',
  '23',
  '-pix_fmt',
  'yuv420p',
  '-r',
  String(MONTAGE_FPS),
  '-g',
  String(MONTAGE_FPS * 2),
  '-threads',
  '1',
  '-video_track_timescale',
  '15360',
];
// A part keeps its sound uncompressed and the join encodes it once. An AAC part
// opens with the encoder's 23 ms lead-in, and joining such parts as they are
// moved the picture behind the sound by it: the video had no frame at its very
// start, so a player that shows the first frame showed an empty box.
const PART_AUDIO = ['-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2'];
const AUDIO_OUT = ['-c:a', 'aac', '-b:a', '128k'];
/** A part's file type: QuickTime takes uncompressed sound as it is. */
export const PART_EXTENSION = 'mov';
const QUIET = ['-y', '-hide_banner', '-loglevel', 'error'];
const SILENCE = 'anullsrc=r=44100:cl=stereo';
const AUDIO_FILTER = 'aresample=44100,aformat=sample_fmts=fltp:channel_layouts=stereo,apad';
// A library file is read where it is stored, by address, with range requests:
// only the part that goes in is fetched. Only the containers a video comes
// in are read: a library "video" is a file somebody uploaded, and a list of
// files or a playlist saved as .mp4 would otherwise have ffmpeg open whatever
// it points to, on this server or inside the network. For the same reason a
// file read from disk may open nothing over the network and a file read by
// address nothing on disk.
export const MONTAGE_CONTAINERS = 'mov,matroska,avi,ogg';
export const readArgs = (source: string): string[] => [
  '-format_whitelist',
  MONTAGE_CONTAINERS,
  '-protocol_whitelist',
  /^https?:\/\//i.test(source) ? 'http,https,tcp,tls' : 'file',
];

// The parts are joined without another encode, so they must also agree on
// colour: every one is converted to BT.709 and says so. Without this one file
// held clips in different colour spaces, and a player that reads the first
// part's only shows the others slightly off.
const TO_BT709 = 'out_color_matrix=bt709:out_range=tv';
const SAY_BT709 =
  'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';
const FROM: Record<ClipColour, string> = {
  other: ':out_primaries=bt709:out_transfer=bt709',
  'untagged-hd': ':in_color_matrix=bt709',
  'untagged-sd': ':in_color_matrix=smpte170m',
};

const frame = (
  size: { width: number; height: number },
  fit: MontageFit,
  colour?: ClipColour
) => {
  const to = `${TO_BT709}${colour ? FROM[colour] : ''}`;
  return fit === 'contain'
    ? `scale=${size.width}:${size.height}:force_original_aspect_ratio=decrease:${to},pad=${size.width}:${size.height}:(ow-iw)/2:(oh-ih)/2:black`
    : `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase:${to},crop=${size.width}:${size.height}`;
};

/** One clip's part, framed for the output, with its text burned in. */
export const segmentArgs = (options: {
  source: string;
  segment: MontageSegment;
  output: MontageOutput;
  fit: MontageFit;
  assPath?: string;
  out: string;
}): string[] => {
  const { source, segment, output, fit, assPath, out } = options;
  const size = MONTAGE_SIZES[output];
  const duration = String(segment.duration);
  const video = [
    // First, so a 60 fps clip is not converted twice as often as it is shown.
    `fps=${MONTAGE_FPS}`,
    frame(size, fit, segment.colour),
    'setsar=1',
    'format=yuv420p',
    SAY_BT709,
    ...(assPath ? [`ass='${filterPath(assPath)}'`] : []),
  ].join(',');
  return [
    ...QUIET,
    ...readArgs(source),
    '-ss',
    String(segment.start),
    '-t',
    duration,
    '-i',
    source,
    ...(segment.hasAudio ? [] : ['-f', 'lavfi', '-t', duration, '-i', SILENCE]),
    '-filter_complex',
    `[0:v:0]${video}[v];[${segment.hasAudio ? '0:a:0' : '1:a:0'}]${AUDIO_FILTER}[a]`,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    duration,
    ...VIDEO_OUT,
    ...PART_AUDIO,
    out,
  ];
};

/** The end card: the brand's background, its logo and one line of text. */
export const endCardArgs = (options: {
  seconds: number;
  output: MontageOutput;
  background: string;
  logoPath?: string;
  assPath?: string;
  out: string;
}): string[] => {
  const { seconds, output, background, logoPath, assPath, out } = options;
  const size = MONTAGE_SIZES[output];
  const duration = String(seconds);
  const fadeIn = 'fade=t=in:st=0:d=0.3';
  const text = assPath ? `,ass='${filterPath(assPath)}'` : '';
  const silence = logoPath ? 2 : 1;
  // The background starts as RGB, so the brand's colour is the one converted.
  const colours = `scale=${TO_BT709},format=yuv420p,${SAY_BT709}`;
  const video = logoPath
    ? `[0:v]format=rgb24[bg];[bg][1:v]overlay=(W-w)/2:${Math.round(size.height * 0.42)}-h/2:format=rgb,${colours}${text},${fadeIn}[v]`
    : `[0:v]format=rgb24,${colours}${text},${fadeIn}[v]`;
  return [
    ...QUIET,
    '-f',
    'lavfi',
    '-t',
    duration,
    '-i',
    `color=c=${ffmpegColour(background)}:s=${size.width}x${size.height}:r=${MONTAGE_FPS}`,
    ...(logoPath ? ['-loop', '1', '-t', duration, '-i', logoPath] : []),
    '-f',
    'lavfi',
    '-t',
    duration,
    '-i',
    SILENCE,
    '-filter_complex',
    `${video};[${silence}:a:0]${AUDIO_FILTER}[a]`,
    '-map',
    '[v]',
    '-map',
    '[a]',
    '-t',
    duration,
    ...VIDEO_OUT,
    ...PART_AUDIO,
    out,
  ];
};

/** The list the concat demuxer reads: one part per line, in order. */
export const concatList = (parts: string[]) =>
  parts.map((part) => `file '${part.replace(/'/g, "'\\''")}'`).join('\n') + '\n';

/** The picture joined as it is, the sound encoded, the index first so it plays while loading. */
export const concatArgs = (listPath: string, out: string): string[] => [
  ...QUIET,
  '-f',
  'concat',
  '-safe',
  '0',
  '-i',
  listPath,
  '-c:v',
  'copy',
  ...AUDIO_OUT,
  '-movflags',
  '+faststart',
  out,
];

/** What ffprobe is asked about a clip, and what its answer means. */
export const probeArgs = (source: string): string[] => [
  '-v',
  'error',
  ...readArgs(source),
  '-show_entries',
  'format=duration:stream=codec_type,width,height,duration,color_space,color_transfer,color_primaries:stream_side_data=rotation',
  '-of',
  'json',
  source,
];

export const readProbe = (json: string): ClipProbe => {
  let parsed: {
    format?: { duration?: string };
    streams?: {
      codec_type?: string;
      width?: number;
      height?: number;
      duration?: string;
      color_space?: string;
      color_transfer?: string;
      color_primaries?: string;
      side_data_list?: { rotation?: number }[];
    }[];
  };
  try {
    parsed = JSON.parse(json);
  } catch {
    parsed = {};
  }
  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const duration = Number(parsed.format?.duration ?? video?.duration ?? 0);
  // A phone's portrait clip is stored on its side with a rotation note;
  // ffmpeg turns it upright, so that is the size that counts.
  const turned =
    Math.abs(video?.side_data_list?.find((side) => side.rotation !== undefined)?.rotation ?? 0) %
      180 ===
    90;
  const width = Number(video?.width ?? 0);
  const height = Number(video?.height ?? 0);
  return {
    duration: Number.isFinite(duration) ? duration : 0,
    width: turned ? height : width,
    height: turned ? width : height,
    hasVideo: !!video && width > 0 && height > 0,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
    ...colourOf(video, width, height),
  };
};

const colourOf = (
  video:
    | { color_space?: string; color_transfer?: string; color_primaries?: string }
    | undefined,
  width: number,
  height: number
): { colour?: ClipColour } => {
  if (!video) return {};
  const says = (value?: string) => !!value && value !== 'unknown';
  // Changing only the matrix and the label would show such a clip in the
  // wrong colours, so its primaries and transfer are converted too.
  if (
    [video.color_primaries, video.color_transfer].some(
      (value) => says(value) && value !== 'bt709'
    )
  ) {
    return { colour: 'other' };
  }
  if (says(video.color_space)) return {};
  return { colour: Math.max(width, height) >= 1280 ? 'untagged-hd' : 'untagged-sd' };
};

import {
  assColour,
  assText,
  captionAss,
  cardTextColour,
  contrast,
  checkMontageRequest,
  ClipColour,
  ClipProbe,
  concatArgs,
  concatList,
  endCardArgs,
  endCardAss,
  endCardSeconds,
  ffmpegColour,
  MONTAGE_LIMITS,
  MontageRequest,
  montageSeconds,
  outputOf,
  planSegments,
  readProbe,
  probeArgs,
  segmentArgs,
} from '@gitroom/nestjs-libraries/videos/montage/montage.plan';

const clip = (duration: number, extra: Partial<ClipProbe> = {}): ClipProbe => ({
  duration,
  width: 1080,
  height: 1920,
  hasVideo: true,
  hasAudio: true,
  ...extra,
});

const message = (run: () => unknown) => {
  try {
    run();
  } catch (err) {
    return `${(err as { getStatus(): number }).getStatus()} ${(err as Error).message}`;
  }
  return 'no error';
};

describe('what a request to put a video together may ask for', () => {
  const ok: MontageRequest = { output: 'vertical', clips: [{ id: 'a' }, { path: 'https://cdn/b.mp4' }] };

  it('takes clips by id or by address', () => {
    expect(message(() => checkMontageRequest(ok))).toBe('no error');
  });

  it('refuses no clips, too many clips and a clip that names nothing', () => {
    expect(message(() => checkMontageRequest({ output: 'vertical', clips: [] }))).toContain('400 Name at least one clip');
    const many = Array.from({ length: MONTAGE_LIMITS.clips + 1 }, () => ({ id: 'a' }));
    expect(message(() => checkMontageRequest({ output: 'vertical', clips: many }))).toContain(
      `at most ${MONTAGE_LIMITS.clips} clips; ${MONTAGE_LIMITS.clips + 1} were given`
    );
    expect(message(() => checkMontageRequest({ output: 'vertical', clips: [{}] }))).toContain('Clip 1 has no id');
  });

  it('refuses, with 400, text and names that are not text (the route takes plain JSON)', () => {
    const bad = (request: unknown) => message(() => checkMontageRequest(request as MontageRequest));
    expect(bad({ clips: [{ id: 'a', caption: 1 }] })).toContain('400 Clip 1: the text on the video must be text');
    expect(bad({ clips: [{ id: { not: 'x' } }] })).toContain('400 Clip 1: the id and the address must be text');
    expect(bad({ clips: [{ path: 7 }] })).toContain('400 Clip 1: the id and the address must be text');
    expect(bad({ clips: [null] })).toContain('400 Clip 1 has no id');
    expect(bad({ clips: [{ id: 'a' }], endCard: { text: 1 } })).toContain("400 The end card's text must be text");
    expect(bad({ clips: [{ id: 'a' }], endCard: 'postra' })).toContain('400 The end card must be an object');
  });

  it('refuses a part that ends before it starts, by the number of the clip', () => {
    expect(
      message(() => checkMontageRequest({ output: 'square', clips: [{ id: 'a' }, { id: 'b', start: 5, end: 2 }] }))
    ).toBe('400 Clip 2: the end must be after the start.');
    expect(message(() => checkMontageRequest({ output: 'square', clips: [{ id: 'a', start: -1 }] }))).toContain(
      'Clip 1: the start'
    );
    expect(
      message(() => checkMontageRequest({ output: 'square', clips: [{ id: 'a', start: Number.NaN }] }))
    ).toContain('Clip 1: the start');
  });

  it('refuses a shape or a fit it does not know, and text that is too long', () => {
    expect(message(() => checkMontageRequest({ ...ok, output: 'round' as never }))).toContain('vertical, horizontal or square');
    expect(message(() => checkMontageRequest({ ...ok, fit: 'stretch' as never }))).toContain('cover or contain');
    expect(
      message(() => checkMontageRequest({ output: 'vertical', clips: [{ id: 'a', caption: 'x'.repeat(141) }] }))
    ).toContain('Clip 1: the text is longer than 140');
    expect(message(() => checkMontageRequest({ ...ok, endCard: { text: 'x'.repeat(81) } }))).toContain('longer than 80');
  });
});

describe('the part of each clip that goes into the video', () => {
  it('uses the whole clip when no part is named, and the named part otherwise', () => {
    const request: MontageRequest = {
      output: 'vertical',
      clips: [{ id: 'a' }, { id: 'b', start: 2, end: 5.5, caption: '  Hello  ' }, { id: 'c', start: 20 }],
    };
    const segments = planSegments(request, [clip(8), clip(8), clip(24.333, { hasAudio: false })]);
    expect(segments).toEqual([
      { index: 0, start: 0, duration: 8, hasAudio: true },
      { index: 1, start: 2, duration: 3.5, hasAudio: true, caption: 'Hello' },
      { index: 2, start: 20, duration: 4.333, hasAudio: false },
    ]);
    expect(montageSeconds(request, segments)).toBe(15.833);
  });

  it('ends a part at the end of the clip when asked for more than there is', () => {
    const [segment] = planSegments({ output: 'vertical', clips: [{ id: 'a', start: 6, end: 30 }] }, [clip(8)]);
    expect(segment.duration).toBe(2);
  });

  it('refuses a start past the end of the clip and a part too short to see', () => {
    expect(message(() => planSegments({ output: 'vertical', clips: [{ id: 'a', start: 9 }] }, [clip(8)]))).toBe(
      '400 Clip 1 is 8 s long; it cannot start at 9 s.'
    );
    expect(
      message(() => planSegments({ output: 'vertical', clips: [{ id: 'a', start: 1, end: 1.2 }] }, [clip(8)]))
    ).toContain('the shortest is 0.5 s');
  });

  it('refuses a file with no picture and one larger than 4K', () => {
    expect(
      message(() => planSegments({ output: 'vertical', clips: [{ id: 'a' }] }, [clip(8, { hasVideo: false })]))
    ).toBe('400 Clip 1 is not a video.');
    expect(
      message(() => planSegments({ output: 'vertical', clips: [{ id: 'a' }] }, [clip(8, { width: 7680, height: 4320 })]))
    ).toContain('Clip 1 is 7680×4320');
  });

  it('counts the end card in the length and refuses a video past the limit, with the numbers', () => {
    const clips = Array.from({ length: 3 }, () => ({ id: 'a' }));
    const probes = clips.map(() => clip(30));
    expect(planSegments({ output: 'vertical', clips }, probes)).toHaveLength(3);
    expect(message(() => planSegments({ output: 'vertical', clips, endCard: { text: 'x' } }, probes))).toBe(
      `400 The video would be 92.5 s long; the longest is ${MONTAGE_LIMITS.seconds} s. Use shorter parts or fewer clips.`
    );
  });

  it('keeps the end card between a second and a half and five seconds', () => {
    const base: MontageRequest = { output: 'vertical', clips: [{ id: 'a' }] };
    expect(endCardSeconds(base)).toBe(0);
    expect(endCardSeconds({ ...base, endCard: {} })).toBe(2.5);
    expect(endCardSeconds({ ...base, endCard: { seconds: 60 } })).toBe(5);
    expect(endCardSeconds({ ...base, endCard: { seconds: 0 } })).toBe(1.5);
  });
});

// "Shorten this clip" came out horizontal from a vertical clip: the assistant
// cannot see a clip and picked a shape.
describe('the shape of the video when none is asked for', () => {
  const request: MontageRequest = { clips: [{ id: 'a' }] };

  it("is the first clip's own", () => {
    expect(outputOf(request, [clip(8)])).toBe('vertical');
    expect(outputOf(request, [clip(8, { width: 1920, height: 1080 }), clip(8)])).toBe('horizontal');
    expect(outputOf(request, [clip(8, { width: 1080, height: 1080 })])).toBe('square');
    expect(outputOf(request, [clip(8, { width: 1080, height: 1350 })])).toBe('vertical');
  });

  it('is the one asked for when there is one', () => {
    expect(outputOf({ ...request, output: 'square' }, [clip(8)])).toBe('square');
    expect(message(() => checkMontageRequest(request))).toBe('no error');
  });
});

describe('text on the video', () => {
  it("shows a customer's text as written, never as ASS commands", () => {
    expect(assText('Half price {\\fs200}today\\Nonly')).toBe('Half price (/fs200)today/Nonly');
    expect(assText('First line\n  \nSecond line')).toBe('First line\\NSecond line');
  });

  it('writes colours the way ASS and ffmpeg read them', () => {
    expect(assColour('#38bdf8')).toBe('&H00F8BD38');
    expect(assColour('red')).toBe('&H00FFFFFF');
    expect(ffmpegColour('#0A0E1A')).toBe('0x0A0E1A');
    expect(ffmpegColour('javascript:1')).toBe('0x0a0e1a');
  });

  it('keeps a caption above the strip the platforms cover on a vertical video', () => {
    const ass = captionAss('Open late on Fridays', 3.5, { width: 1080, height: 1920 });
    expect(ass).toContain('PlayResX: 1080');
    expect(ass).toContain('PlayResY: 1920');
    // bottom margin: a fifth of the height
    expect(ass).toMatch(/Style: Caption,.*,2,86,86,384,1\n/);
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:03.50,Caption,,0,0,0,,Open late on Fridays');
  });

  it("keeps the kit's text colour on the end card only when it can be read on the kit's background", () => {
    // White text on a light grey second colour: nothing to read.
    expect(cardTextColour('#ffffff', '#d3d7de')).toBe('#0a0e1a');
    expect(cardTextColour('#111111', '#101418')).toBe('#ffffff');
    // Readable pairs stay as the kit has them.
    expect(cardTextColour('#ffffff', '#0a0e1a')).toBe('#ffffff');
    expect(cardTextColour('#c2185b', '#ffffff')).toBe('#c2185b');
    // Nonsense in the kit: white on the dark default.
    expect(cardTextColour('', 'blue')).toBe('#ffffff');
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
  });

  it("puts the end card's line under the logo, or in the middle without one", () => {
    const size = { width: 1080, height: 1920 };
    expect(endCardAss('postra.co.uk', 2.5, size, '#ffffff', true)).toContain('\\pos(540,1267)}postra.co.uk');
    expect(endCardAss('postra.co.uk', 2.5, size, '#ffffff', false)).toContain('\\pos(540,960)}postra.co.uk');
  });
});

describe('the ffmpeg runs', () => {
  const segment = { index: 0, start: 2, duration: 3.5, hasAudio: true };

  it('reads only the part asked for and frames it for the output', () => {
    const args = segmentArgs({ source: 'https://cdn/a.mp4', segment, output: 'vertical', fit: 'cover', out: '/t/p.mp4' });
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-i') + 2)).toEqual(['-ss', '2', '-t', '3.5', '-i', 'https://cdn/a.mp4']);
    const graph = args[args.indexOf('-filter_complex') + 1];
    expect(graph).toContain('scale=1080:1920:force_original_aspect_ratio=increase:out_color_matrix=bt709:out_range=tv,crop=1080:1920');
    expect(graph).toContain('[0:a:0]aresample=44100');
    expect(args).toEqual(expect.arrayContaining(['libx264', 'yuv420p', 'pcm_s16le']));
    expect(args[args.length - 1]).toBe('/t/p.mp4');
  });

  it('reads only video containers, and a file by address opens nothing on disk and the other way round', () => {
    // A list of files saved as .mp4 is read by ffmpeg as "concat" and opens
    // whatever it names; the whitelist is what stops it.
    for (const args of [
      segmentArgs({ source: 'https://cdn/a.mp4', segment, output: 'vertical', fit: 'cover', out: '/t/p.mp4' }),
      probeArgs('https://cdn/a.mp4'),
    ]) {
      expect(args[args.indexOf('-format_whitelist') + 1]).toBe('mov,matroska,avi,ogg');
      expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('http,https,tcp,tls');
      expect(args.indexOf('-format_whitelist')).toBeLessThan(args.lastIndexOf('https://cdn/a.mp4'));
    }
    const local = probeArgs('/uploads/2026/a.mp4');
    expect(local[local.indexOf('-protocol_whitelist') + 1]).toBe('file');
  });

  it('shows the whole clip with bars when asked to contain it', () => {
    const args = segmentArgs({ source: 'a.mp4', segment, output: 'horizontal', fit: 'contain', out: 'p.mp4' });
    expect(args[args.indexOf('-filter_complex') + 1]).toContain(
      'scale=1920:1080:force_original_aspect_ratio=decrease:out_color_matrix=bt709:out_range=tv,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black'
    );
  });

  it('gives a clip without sound a silent track, so every part joins', () => {
    const args = segmentArgs({
      source: 'a.mp4',
      segment: { ...segment, hasAudio: false },
      output: 'square',
      fit: 'cover',
      out: 'p.mp4',
    });
    expect(args).toEqual(expect.arrayContaining(['anullsrc=r=44100:cl=stereo']));
    expect(args[args.indexOf('-filter_complex') + 1]).toContain('[1:a:0]aresample=44100');
  });

  it('burns the text in from its file, with the path escaped for the filter', () => {
    const args = segmentArgs({
      source: 'a.mp4',
      segment,
      output: 'vertical',
      fit: 'cover',
      assPath: "/tmp/it's:here/part.ass",
      out: 'p.mp4',
    });
    expect(args[args.indexOf('-filter_complex') + 1]).toContain("ass='/tmp/it\\'s\\:here/part.ass'");
  });

  it('converts every part to the same colours and says so in the file', () => {
    const said = 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709';
    const graph = (colour?: ClipColour) => {
      const args = segmentArgs({ source: 'a.mp4', segment: { ...segment, colour }, output: 'vertical', fit: 'cover', out: 'p.mp4' });
      return args[args.indexOf('-filter_complex') + 1];
    };
    for (const colour of [undefined, 'other', 'untagged-hd', 'untagged-sd'] as const) {
      expect(graph(colour)).toContain('out_color_matrix=bt709:out_range=tv');
      expect(graph(colour)).toContain(said);
    }
    expect(graph('other')).toContain(':out_primaries=bt709:out_transfer=bt709');
    expect(graph('untagged-hd')).toContain(':in_color_matrix=bt709');
    expect(graph('untagged-sd')).toContain(':in_color_matrix=smpte170m');
    const card = endCardArgs({ seconds: 2, output: 'square', background: '#38bdf8', out: 'c.mp4' });
    expect(card[card.indexOf('-filter_complex') + 1]).toContain(said);
  });

  it('builds the end card with and without a logo', () => {
    const withLogo = endCardArgs({ seconds: 2.5, output: 'vertical', background: '#0a0e1a', logoPath: '/t/logo.png', assPath: '/t/card.ass', out: '/t/card.mp4' });
    expect(withLogo).toEqual(expect.arrayContaining(['color=c=0x0a0e1a:s=1080x1920:r=30', '/t/logo.png']));
    expect(withLogo[withLogo.indexOf('-filter_complex') + 1]).toContain('[bg][1:v]overlay=(W-w)/2:806-h/2');
    expect(withLogo[withLogo.indexOf('-filter_complex') + 1]).toContain('[2:a:0]');
    const textOnly = endCardArgs({ seconds: 2.5, output: 'square', background: 'nonsense', assPath: '/t/card.ass', out: '/t/card.mp4' });
    expect(textOnly).toEqual(expect.arrayContaining(['color=c=0x0a0e1a:s=1080x1080:r=30']));
    expect(textOnly[textOnly.indexOf('-filter_complex') + 1]).toContain('[1:a:0]');
  });

  it('lists the parts in order for the join', () => {
    expect(concatList(['/t/part-0.mp4', "/t/o'k.mp4"])).toBe("file '/t/part-0.mp4'\nfile '/t/o'\\''k.mp4'\n");
  });
});

describe("what ffprobe's answer means", () => {
  it('tells a clip in other colours and a file that does not name its colours', () => {
    const colour = (stream: Record<string, unknown>) =>
      readProbe(
        JSON.stringify({ format: { duration: '1' }, streams: [{ codec_type: 'video', width: 1080, height: 1920, ...stream }] })
      ).colour;
    expect(colour({ color_space: 'bt2020nc', color_transfer: 'arib-std-b67', color_primaries: 'bt2020' })).toBe('other');
    expect(colour({ color_space: 'bt2020nc', color_transfer: 'bt709', color_primaries: 'bt2020' })).toBe('other');
    expect(colour({ color_space: 'smpte170m', color_transfer: 'smpte170m', color_primaries: 'smpte170m' })).toBe('other');
    expect(colour({ color_space: 'bt709', color_transfer: 'bt709', color_primaries: 'bt709' })).toBeUndefined();
    // The matrix alone is converted from what the file names.
    expect(colour({ color_space: 'smpte170m' })).toBeUndefined();
    expect(colour({})).toBe('untagged-hd');
    expect(colour({ color_space: 'unknown', width: 640, height: 480 })).toBe('untagged-sd');
  });

  it('reads length, size and whether there is sound', () => {
    const probe = readProbe(
      JSON.stringify({
        format: { duration: '8.000000' },
        streams: [
          { codec_type: 'video', width: 1080, height: 1920 },
          { codec_type: 'audio' },
        ],
      })
    );
    expect(probe).toEqual({
      duration: 8,
      width: 1080,
      height: 1920,
      hasVideo: true,
      hasAudio: true,
      colour: 'untagged-hd',
    });
  });

  it("turns a phone's sideways clip upright", () => {
    const probe = readProbe(
      JSON.stringify({
        format: { duration: '3.2' },
        streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }],
      })
    );
    expect(probe).toMatchObject({ width: 1080, height: 1920, hasAudio: false });
  });

  it('calls a sound file and nonsense not a video', () => {
    expect(readProbe(JSON.stringify({ format: { duration: '3' }, streams: [{ codec_type: 'audio' }] })).hasVideo).toBe(false);
    expect(readProbe('not json')).toMatchObject({ hasVideo: false, duration: 0 });
  });
});

// An AAC part opens with the encoder's lead-in, and parts joined as they were
// put the first frame 23 ms into the video: a phone's preview was an empty box.
describe('the sound of a joined video', () => {
  it('is encoded once, at the join, and the picture is not', () => {
    const args = concatArgs('/tmp/parts.txt', '/tmp/video.mp4');
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy');
    expect(args[args.indexOf('-c:a') + 1]).toBe('aac');
    expect(args).not.toContain('-c');
  });

  it('is uncompressed in the end card, as in every part', () => {
    const args = endCardArgs({ seconds: 2, output: 'vertical', background: '#0a0e1a', out: '/tmp/card.mov' });
    expect(args[args.indexOf('-c:a') + 1]).toBe('pcm_s16le');
  });
});

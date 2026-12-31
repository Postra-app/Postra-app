const reportFeature = jest.fn();
jest.mock('@gitroom/react/helpers/report.feature', () => ({
  ...jest.requireActual('@gitroom/react/helpers/report.feature'),
  reportFeature: (...args: unknown[]) => reportFeature(...args),
}));
const captureException = jest.fn();
jest.mock('@sentry/nextjs', () => ({
  captureException: (...args: unknown[]) => captureException(...args),
}));

import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';
import { FetchHandledError } from '@gitroom/helpers/utils/fetch.errors';
import { VideoTooLargeError } from '@gitroom/frontend/components/video-studio/load-library-media';
import { RefusedAnswer, startStudioAction, studioFailed } from './studio-action';

const ended = () => reportFeature.mock.calls.filter(([f]) => f !== 'studio.start');

beforeEach(() => {
  reportFeature.mockClear();
  captureException.mockClear();
});

describe('startStudioAction', () => {
  it('reports the start at once and one ending, the first', () => {
    const action = startStudioAction('studio.video.trim');
    expect(reportFeature.mock.calls).toEqual([
      ['studio.start', 'ok', { code: 'studio.video.trim' }],
    ]);
    action.ok();
    action.failed(new Error('late'));
    expect(ended()).toEqual([
      ['studio.video.trim', 'ok', { startedAt: expect.any(Number) }],
    ]);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('sends the exception of a defect, and only its name in the event', () => {
    const error = new TypeError('cannot read holiday-video.mp4');
    startStudioAction('studio.video.slideshow').failed(error);
    expect(ended()[0].slice(0, 2)).toEqual(['studio.video.slideshow', 'failed']);
    expect(ended()[0][2].code).toBe('TypeError');
    expect(captureException).toHaveBeenCalledWith(error, {
      tags: { studio_action: 'studio.video.slideshow' },
    });
  });

  it.each([
    ['an answer already on the screen', new FetchHandledError(429), 'rejected', 'HTTP_429'],
    ['a refusal of the API', new RefusedAnswer(413), 'rejected', 'HTTP_413'],
    ['a file over the limit', new VideoTooLargeError(), 'rejected', 'VideoTooLargeError'],
    ['no network', new TypeError('Failed to fetch'), 'failed', 'NoConnection'],
  ])('does not call %s a defect', (_, error, outcome, code) => {
    studioFailed('studio.video.load', error);
    expect(ended()).toEqual([
      ['studio.video.load', outcome, expect.objectContaining({ code })],
    ]);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('reports one failure once, however many catches it passes', () => {
    const error = new Error('encoder');
    startStudioAction('studio.video.text').failed(error);
    studioFailed('studio.video.text', error);
    expect(ended()).toHaveLength(1);
    expect(captureException).toHaveBeenCalledTimes(1);
  });
});

// A message on the screen without its cause is a complaint nobody can look
// into. Every `catch` in Studio that shows one has to hand the error on.
describe('every catch in Studio that shows a message', () => {
  const COMPONENTS = join(__dirname, '..');
  const files = ['studio', 'design-editor', 'video-studio'].flatMap((dir) =>
    readdirSync(join(COMPONENTS, dir), { recursive: true })
      .map((name) => join(COMPONENTS, dir, String(name)))
      .filter((path) => /\.tsx?$/.test(path) && !/\.spec\.tsx?$/.test(path))
  );
  const SHOWS = /\b(toaster(Ref)?\.(show|current)|setRenderError\(true|setLoadFailed\(true|reason: 'network')/;
  const HANDS_ON = /\b(studioFailed\(|\w+\.failed\(|codeOfError\()/;

  const catches = (path: string) => {
    const text = readFileSync(path, 'utf8');
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
    const found: { where: string; body: string }[] = [];
    const add = (node: ts.Node) =>
      found.push({
        where: `${relative(COMPONENTS, path)}:${
          source.getLineAndCharacterOfPosition(node.getStart()).line + 1
        }`,
        body: node.getText(),
      });
    const visit = (node: ts.Node) => {
      if (ts.isCatchClause(node)) add(node.block);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'catch' &&
        node.arguments[0]
      ) {
        add(node.arguments[0]);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };

  const showing = files.flatMap(catches).filter(({ body }) => SHOWS.test(body));

  it('is found', () => {
    expect(showing.length).toBeGreaterThan(25);
  });

  it('hands the error on', () => {
    expect(
      showing.filter(({ body }) => !HANDS_ON.test(body)).map(({ where }) => where)
    ).toEqual([]);
  });
});

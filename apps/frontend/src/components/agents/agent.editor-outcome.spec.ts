import { CHANNELS_NOT_CONNECTED, editorAnswer, editorOutcome } from './agent.editor-outcome';

// Closing the editor the assistant opened must give the assistant an answer,
// not leave the chat at "Opening the editor…".
describe('the answer the assistant gets from the post editor', () => {
  it('says every post was saved when all were', () => {
    expect(editorOutcome(3, 3, false)).toBe('User scheduled all the posts');
  });

  it('says the editor was closed, how many were saved and that the rest were not opened', () => {
    const answer = editorOutcome(1, 48, true);
    expect(answer).toContain('closed the editor without saving');
    expect(answer).toContain('1 of 48 posts were saved');
    expect(answer).toContain('the other 46 were not opened');
    expect(answer).toContain('Do not open the editor again on your own');
  });

  it('does not mention other posts when the closed one was the last', () => {
    expect(editorOutcome(0, 1, true)).not.toContain('were not opened');
  });
});

describe('the answer when a channel is not connected', () => {
  it('starts with the missing channel and still reports a close after it', () => {
    const answer = editorAnswer(0, 3, true, ['gone-channel']);
    expect(answer.startsWith(CHANNELS_NOT_CONNECTED)).toBe(true);
    expect(answer).toContain('gone-channel');
    expect(answer).toContain('closed the editor without saving');
    expect(answer).toContain('Do not open the editor again on your own');
  });

  it('reports only the missing channel when nothing was closed', () => {
    const answer = editorAnswer(2, 3, false, ['gone-channel']);
    expect(answer.startsWith(CHANNELS_NOT_CONNECTED)).toBe(true);
    expect(answer).not.toContain('closed the editor');
  });
});

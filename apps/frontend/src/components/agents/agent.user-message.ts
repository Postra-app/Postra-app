// A user's message in the agent chat as HTML. The message is what someone
// typed (in a shared thread, a teammate): it stays text. Only the media lines
// the chat input adds ("Image: <url>", "Video: <url>") become tags, and only
// for our own media; the channel list the input appends is not shown.
//
// The text is escaped before the tags are built (upstream 6e0a37db9). The
// sanitiser that runs on the result afterwards drops scripts but keeps
// ordinary markup, so without the escape a typed <img> loaded from any host
// (carrying the reader's address out without a click) and a typed link or
// form looked like part of the app.
const escapeHtml = (text: string) =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// The address as typed, for the own-media check (the escape turned & into
// &amp;; it goes back into the tag escaped).
const typed = (escaped: string) => escaped.trim().replace(/&amp;/g, '&');

export const userMessageHtml = (
  text: string,
  isOwnMedia: (url: string) => boolean
) =>
  escapeHtml(text)
    .replace(/Video: (http.*mp4\n)/g, (match, p1) => {
      if (!isOwnMedia(typed(p1))) return match;
      return `<video controls class="h-[150px] w-[150px] rounded-[8px] mb-[10px]"><source src="${p1.trim()}" type="video/mp4">Your browser does not support the video tag.</video>`;
    })
    .replace(/Image: (http.*\n)/g, (match, p1) => {
      if (!isOwnMedia(typed(p1))) return match;
      return `<img alt="Image from the agent" src="${p1.trim()}" class="h-[150px] w-[150px] max-w-full border border-newBgColorInner" />`;
    })
    .replace(/\[\-\-Media\-\-\](.*)\[\-\-Media\-\-\]/g, (match, p1) => {
      return `<div class="flex justify-center mt-[20px]">${p1}</div>`;
    })
    .replace(/(\[--integrations--\][\s\S]*?\[--integrations--\])/g, () => ``);

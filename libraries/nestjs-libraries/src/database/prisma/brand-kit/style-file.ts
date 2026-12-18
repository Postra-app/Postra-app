import { BadRequestException } from '@nestjs/common';
import { basename } from 'path';

/**
 * A file for "How you write": a style guide, the customer's own posts, or
 * instructions they once wrote for ChatGPT or Claude. Only its text is kept,
 * and it reaches a prompt as untrusted data (studio-ai makeWritingStyle).
 */
export const STYLE_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** What the style is made from; the rest of a long file is rarely the point. */
export const STYLE_FILE_MAX_CHARS = 20000;

const TEXT_EXTENSIONS = ['.txt', '.md', '.markdown'];

const isPdf = (buffer: Buffer) => buffer.subarray(0, 5).toString('latin1') === '%PDF-';

const readPdf = async (buffer: Buffer): Promise<string> => {
  // unpdf is an ES module; Node loads it through require (file.type.ts).
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { extractText, getDocumentProxy } = require('unpdf');
  try {
    const pdf = await getDocumentProxy(new Uint8Array(buffer));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text ?? '');
  } catch {
    throw new BadRequestException('We could not open this PDF. Try another file, or paste the text instead.');
  }
};

const readText = (buffer: Buffer): string => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^﻿/, '');
  } catch {
    throw new BadRequestException('This file is not plain text. Upload a TXT, MD or PDF file.');
  }
};

export const readStyleFile = async (file: {
  buffer: Buffer;
  originalname?: string;
  size?: number;
}): Promise<{ name: string; text: string }> => {
  if (!file?.buffer?.length) {
    throw new BadRequestException('No file was sent');
  }
  if (file.buffer.length > STYLE_FILE_MAX_BYTES) {
    throw new BadRequestException('The file is larger than 2 MB.');
  }

  const name = basename(String(file.originalname || 'file')).slice(0, 120);
  const extension = name.toLowerCase().slice(name.lastIndexOf('.'));
  let text: string;
  if (isPdf(file.buffer)) {
    text = await readPdf(file.buffer);
  } else if (TEXT_EXTENSIONS.includes(extension)) {
    text = readText(file.buffer);
    if (text.includes('\u0000')) {
      throw new BadRequestException('This file is not plain text. Upload a TXT, MD or PDF file.');
    }
  } else {
    throw new BadRequestException('Upload a TXT, MD or PDF file.');
  }

  const clean = text.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) {
    throw new BadRequestException('We could not find any text in this file. If it is a scanned PDF, paste the text instead.');
  }
  return { name, text: clean.slice(0, STYLE_FILE_MAX_CHARS) };
};

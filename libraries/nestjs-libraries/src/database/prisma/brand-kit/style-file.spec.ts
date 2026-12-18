import { readStyleFile, STYLE_FILE_MAX_BYTES, STYLE_FILE_MAX_CHARS } from './style-file';

/** A real one-page PDF with one line of text, offsets counted as a reader needs them. */
const pdfWith = (line: string): Buffer => {
  const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
};

describe('a file for "How you write"', () => {
  it('reads a TXT and an MD file', async () => {
    await expect(
      readStyleFile({ buffer: Buffer.from('﻿Short sentences.\r\nNo emoji.\n\n\n\nThanks!'), originalname: 'style.txt' })
    ).resolves.toEqual({ name: 'style.txt', text: 'Short sentences.\nNo emoji.\n\nThanks!' });
    await expect(
      readStyleFile({ buffer: Buffer.from('# Voice\n- warm'), originalname: 'notes.MD' })
    ).resolves.toMatchObject({ text: '# Voice\n- warm' });
  });

  it('reads the text of a PDF', async () => {
    const { text } = await readStyleFile({ buffer: pdfWith('Write like a friendly neighbour'), originalname: 'guide.pdf' });
    expect(text).toContain('Write like a friendly neighbour');
  });

  it('refuses other files, binary text and a PDF that is not one', async () => {
    await expect(readStyleFile({ buffer: Buffer.from('hello'), originalname: 'style.docx' })).rejects.toThrow(
      'Upload a TXT, MD or PDF file.'
    );
    await expect(readStyleFile({ buffer: Buffer.from([0x68, 0xff, 0xfe, 0x00]), originalname: 'a.txt' })).rejects.toThrow(
      'This file is not plain text'
    );
    await expect(readStyleFile({ buffer: Buffer.from('%PDF-1.4 broken'), originalname: 'a.pdf' })).rejects.toThrow(
      'We could not open this PDF'
    );
  });

  it('says so when there is no text in it', async () => {
    await expect(readStyleFile({ buffer: Buffer.from('  \n\n '), originalname: 'empty.txt' })).rejects.toThrow(
      'We could not find any text in this file'
    );
  });

  it('keeps to 2 MB and to the length the style is made from', async () => {
    await expect(
      readStyleFile({ buffer: Buffer.alloc(STYLE_FILE_MAX_BYTES + 1, 'a'), originalname: 'big.txt' })
    ).rejects.toThrow('larger than 2 MB');
    const { text } = await readStyleFile({ buffer: Buffer.from('a'.repeat(STYLE_FILE_MAX_CHARS + 10)), originalname: 'long.txt' });
    expect(text).toHaveLength(STYLE_FILE_MAX_CHARS);
  });

  it('keeps only the name of the file, never a path', async () => {
    const { name } = await readStyleFile({ buffer: Buffer.from('ok'), originalname: '../../etc/style.txt' });
    expect(name).toBe('style.txt');
  });
});

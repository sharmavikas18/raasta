import { createRequire } from 'node:module';
import { dirname, join, sep } from 'node:path';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const requireFromPdfModule = createRequire(import.meta.url);
const pdfAssets = dirname(requireFromPdfModule.resolve('pdfjs-dist/package.json'));
const MAX_PAGES = 100;
const MAX_TEXT_LENGTH = 75_000;

export async function readPdfText(bytes: Uint8Array): Promise<string> {
  const task = getDocument({
    data: Uint8Array.from(bytes),
    useSystemFonts: false,
    standardFontDataUrl: join(pdfAssets, 'standard_fonts') + sep,
    cMapUrl: join(pdfAssets, 'cmaps') + sep,
    wasmUrl: join(pdfAssets, 'wasm') + sep,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MAX_PAGES) throw new Error('PDF has too many pages for text extraction.');

    const pages: string[] = [];
    let length = 0;
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : ' ') : '').join('').trim();
      page.cleanup();
      if (!text) continue;

      const section = `[Page ${pageNumber}]\n${text}`;
      length += section.length + 2;
      if (length > MAX_TEXT_LENGTH) throw new Error('PDF has too much text for one analysis.');
      pages.push(section);
    }
    if (!pages.length) throw new Error('PDF contains no extractable text.');
    return pages.join('\n\n');
  } finally {
    await task.destroy();
  }
}

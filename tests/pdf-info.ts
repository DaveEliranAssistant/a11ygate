import type { TextItem, TextMarkedContent } from 'pdfjs-dist/types/src/display/api';

export function joinPdfText(items: (TextItem | TextMarkedContent)[]): string {
  let text = '';
  let previous: TextItem | undefined;
  // Allow sub-point rounding differences between adjacent PDF text runs.
  const tolerance = 0.5;
  for (const item of items) {
    if (!('str' in item)) continue;
    if (item.str) {
      const [x, y] = item.transform.slice(4);
      if (previous) {
        const [previousX, previousY] = previous.transform.slice(4);
        if (Math.abs(y - previousY) > tolerance ||
          Math.abs(x - (previousX + previous.width)) > tolerance) {
          text += ' ';
        }
      }
      text += item.str;
      previous = item;
    }
    if (item.hasEOL) {
      text += ' ';
      previous = undefined;
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** Whitespace-normalised text of each PDF page, via pdfjs-dist (devDependency). */
export async function pdfInfo(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, isEvalSupported: false }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(joinPdfText(content.items));
  }
  const meta = await doc.getMetadata();
  const markInfo = await doc.getMarkInfo();
  const outline = await doc.getOutline();
  await doc.destroy();
  return { pages, info: meta.info as Record<string, unknown>, markInfo, outline };
}

/** Rejoin ligatures that pdf.js can extract as separate items, such as "certi fi cation". */
export function rejoinLigatures(text: string): string {
  return text.replace(/ (ffi|ffl|ff|fi|fl) /g, '$1');
}

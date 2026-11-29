import { expect, it } from 'vitest';
import { joinPdfText } from './pdf-info';

function item(str: string, x: number, y: number, width: number, hasEOL = false) {
  return { str, dir: 'ltr', transform: [10, 0, 0, 10, x, y], width, height: 10, fontName: 'fixture', hasEOL };
}

it('joins adjacent runs while preserving word spaces and line breaks', () => {
  expect(joinPdfText([
    item('certi', 10, 40, 20),
    { ...item('fi', 30, 40, 5), fontName: 'ligature' },
    item('cation', 35, 40, 25),
    item('or ', 64, 40, 10),
    item('advice', 74, 40, 24),
    item('site.tes', 98, 30, 30),
    item('t', 128.1, 30, 4, true),
    item('next', 132, 30, 16),
  ])).toBe('certification or advice site.test next');
});

import type { DocumentRecord } from './contracts.ts';
import type { DocumentPreviewKind } from './media-contracts.ts';

const rasterMimes = new Set(['image/jpeg', 'image/png', 'image/webp']);
/** Only passive, supported formats are preview candidates. The download endpoint checks bytes again. */
export function documentPreviewKind(document: Pick<DocumentRecord, 'mime' | 'demo'>): DocumentPreviewKind | null {
  if (document.demo) return null;
  return rasterMimes.has(document.mime) ? 'image' : document.mime === 'application/pdf' ? 'pdf' : null;
}
export function verifiedPreviewKind(bytes: Uint8Array, mime: string): DocumentPreviewKind | null {
  const ascii = (offset: number, text: string) => bytes.length >= offset + text.length && [...text].every((letter, index) => bytes[offset + index] === letter.charCodeAt(0));
  if (mime === 'image/png' && bytes.length >= 24 && [137,80,78,71,13,10,26,10].every((value,index) => bytes[index] === value) && ascii(12,'IHDR')) return 'image';
  if (mime === 'image/jpeg' && bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 && bytes[3] !== 0) return 'image';
  if (mime === 'image/webp' && bytes.length >= 16 && ascii(0,'RIFF') && ascii(8,'WEBP') && (ascii(12,'VP8 ') || ascii(12,'VP8L') || ascii(12,'VP8X'))) return 'image';
  if (mime === 'application/pdf' && bytes.length >= 8 && ascii(0,'%PDF-') && bytes[5] >= 49 && bytes[5] <= 50 && bytes[6] === 46 && bytes[7] >= 48 && bytes[7] <= 57) return 'pdf';
  return null;
}
export function mediaDocumentUrl(id: string, workspaceId: string, inline = false): string {
  const query = new URLSearchParams(); if (workspaceId) query.set('workspaceId', workspaceId); if (inline) query.set('inline', '1');
  return '/api/documents/' + encodeURIComponent(id) + (query.size ? '?' + query.toString() : '');
}

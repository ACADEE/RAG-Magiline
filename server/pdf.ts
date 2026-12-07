import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from './types.ts';

export class PdfValidationError extends Error {
  public readonly code: string;
  public readonly recoverable: boolean;

  constructor(code: string, message: string, recoverable: boolean) {
    super(message);
    this.name = 'PdfValidationError';
    this.code = code;
    this.recoverable = recoverable;
  }
}

export interface ExtractedChunkDraft {
  chunkIndex: number;
  chunkType: 'text' | 'visual';
  visualTitle?: string;
  text: string;
  firstPage?: number;
  lastPage?: number;
}

export interface ValidatedPdfContent {
  pageCount: number;
  totalChars: number;
  chunks: ExtractedChunkDraft[];
  visualPages: number[];
}

interface PageTextEntry {
  pageNumber: number;
  text: string;
}

function normalizePageText(raw: string): string {
  return raw
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function validateAndExtractPdf(buffer: Buffer): Promise<ValidatedPdfContent> {
  if (!buffer || buffer.length === 0) {
    throw new PdfValidationError(
      'PDF_EMPTY_FILE',
      'Le fichier envoyé est vide.',
      false,
    );
  }

  if (buffer.length > MAX_PDF_BYTES) {
    throw new PdfValidationError(
      'PDF_TOO_LARGE',
      'Le document dépasse la limite autorisée de 20 Mo.',
      false,
    );
  }

  const headerSlice = buffer.subarray(0, Math.min(1024, buffer.length)).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new PdfValidationError(
      'INVALID_PDF_FORMAT',
      'Le fichier fourni n’est pas un document PDF valide (signature %PDF manquante).',
      false,
    );
  }

  let loadingTask: ReturnType<typeof pdfjsLib.getDocument> | null = null;
  let pdfDocument: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
  try {
    loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    pdfDocument = await loadingTask.promise;
  } catch (error) {
    const errName = error instanceof Error ? error.name : '';
    const errMsg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (
      errName === 'PasswordException' ||
      errMsg.includes('password') ||
      errMsg.includes('encrypted')
    ) {
      throw new PdfValidationError(
        'PDF_LOCKED',
        'Ce PDF est protégé ou verrouillé par un mot de passe. Déverrouillez-le avant de l’importer.',
        false,
      );
    }
    throw new PdfValidationError(
      'PDF_CORRUPTED',
      'Impossible d’ouvrir ce PDF : le fichier semble corrompu ou endommagé.',
      false,
    );
  }

  try {
    const pageCount = pdfDocument.numPages;
    if (pageCount <= 0) {
      throw new PdfValidationError(
        'PDF_NO_PAGES',
        'Ce document PDF ne contient aucune page exploitable.',
        false,
      );
    }

    if (pageCount > MAX_PDF_PAGES) {
      throw new PdfValidationError(
        'PDF_TOO_MANY_PAGES',
        `Ce document contient ${pageCount} pages, au-delà de la limite de ${MAX_PDF_PAGES} pages.`,
        false,
      );
    }

    const pages: PageTextEntry[] = [];
    const visualPages: number[] = [];
    let totalNonWhitespace = 0;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await pdfDocument.getPage(pageNumber);
      const textContent = await page.getTextContent();
      const lines: string[] = [];
      let currentLine = '';
      let lastY: number | null = null;

      for (const item of textContent.items) {
        if (!('str' in item)) continue;
        const str = item.str;
        const transform = Array.isArray(item.transform) ? item.transform : null;
        const y = transform && typeof transform[5] === 'number' ? transform[5] : null;

        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
          }
          currentLine = str;
        } else {
          currentLine = currentLine ? `${currentLine} ${str}` : str;
        }
        if (y !== null) {
          lastY = y;
        }
        if ('hasEOL' in item && item.hasEOL && currentLine.trim()) {
          lines.push(currentLine.trim());
          currentLine = '';
        }
      }
      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }

      const normalized = normalizePageText(lines.join('\n'));
      const pageNonWs = normalized.replace(/\s+/g, '').length;
      totalNonWhitespace += pageNonWs;
      if (normalized.length > 0) {
        pages.push({ pageNumber, text: normalized });
      }

      // Inspect PDF operator list to detect embedded raster images or vector diagrams/charts
      try {
        const opList = await page.getOperatorList();
        let imageOps = 0;
        let vectorOps = 0;
        for (const op of opList.fnArray) {
          if (
            op === pdfjsLib.OPS.paintImageXObject ||
            op === pdfjsLib.OPS.paintInlineImageXObject ||
            op === pdfjsLib.OPS.paintImageMaskXObject
          ) {
            imageOps += 1;
          } else if (
            op === pdfjsLib.OPS.constructPath ||
            op === pdfjsLib.OPS.stroke ||
            op === pdfjsLib.OPS.fill ||
            op === pdfjsLib.OPS.eoFill
          ) {
            vectorOps += 1;
          }
        }
        if (imageOps >= 1 || vectorOps >= 25 || pageNonWs < 40) {
          visualPages.push(pageNumber);
        }
      } catch {
        if (pageNonWs < 40) {
          visualPages.push(pageNumber);
        }
      }
    }

    if (totalNonWhitespace < 30 && visualPages.length === 0) {
      throw new PdfValidationError(
        'PDF_EMPTY_CONTENT',
        'Aucun contenu texte ou visuel exploitable n’a été détecté dans ce PDF.',
        false,
      );
    }

    const chunks = buildPageAwareChunks(pages, 1100, 180);

    return {
      pageCount,
      totalChars: totalNonWhitespace,
      chunks,
      visualPages,
    };
  } finally {
    await pdfDocument.cleanup();
    if (loadingTask) {
      await loadingTask.destroy();
    }
  }
}

function splitLongParagraph(paragraph: string, maxLen: number, overlap: number): string[] {
  if (paragraph.length <= maxLen) return [paragraph];
  const parts: string[] = [];
  let start = 0;
  while (start < paragraph.length) {
    let end = Math.min(start + maxLen, paragraph.length);
    if (end < paragraph.length) {
      const lastSpace = paragraph.lastIndexOf(' ', end);
      if (lastSpace > start + Math.floor(maxLen * 0.5)) {
        end = lastSpace;
      }
    }
    const slice = paragraph.slice(start, end).trim();
    if (slice.length > 0) {
      parts.push(slice);
    }
    if (end >= paragraph.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return parts;
}

function buildPageAwareChunks(
  pages: PageTextEntry[],
  targetMaxChars: number,
  overlapChars: number,
): ExtractedChunkDraft[] {
  const segments: Array<{ pageNumber: number; text: string }> = [];
  for (const p of pages) {
    const paragraphs = p.text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean);
    for (const para of paragraphs) {
      const subParts = splitLongParagraph(para, targetMaxChars, overlapChars);
      for (const part of subParts) {
        segments.push({ pageNumber: p.pageNumber, text: part });
      }
    }
  }

  const chunks: ExtractedChunkDraft[] = [];
  let currentText = '';
  let firstPage: number | undefined;
  let lastPage: number | undefined;
  let chunkIndex = 0;

  for (const seg of segments) {
    const candidate = currentText ? `${currentText}\n\n${seg.text}` : seg.text;
    if (currentText && candidate.length > targetMaxChars) {
      chunks.push({
        chunkIndex,
        chunkType: 'text',
        text: currentText.trim(),
        firstPage,
        lastPage,
      });
      chunkIndex += 1;

      const tail = currentText.slice(-overlapChars).trim();
      if (tail.length > 40 && lastPage !== undefined) {
        currentText = `${tail}\n\n${seg.text}`;
        firstPage = Math.min(lastPage, seg.pageNumber);
        lastPage = Math.max(lastPage, seg.pageNumber);
      } else {
        currentText = seg.text;
        firstPage = seg.pageNumber;
        lastPage = seg.pageNumber;
      }
    } else {
      currentText = candidate;
      firstPage = firstPage === undefined ? seg.pageNumber : Math.min(firstPage, seg.pageNumber);
      lastPage = lastPage === undefined ? seg.pageNumber : Math.max(lastPage, seg.pageNumber);
    }
  }

  if (currentText.trim()) {
    chunks.push({
      chunkIndex,
      chunkType: 'text',
      text: currentText.trim(),
      firstPage,
      lastPage,
    });
  }

  return chunks;
}

import path from 'path';
import * as XLSX from 'xlsx';
import {
  PdfValidationError,
  validateAndExtractPdf,
  type ExtractedChunkDraft,
} from './pdf.ts';
import { MAX_PDF_BYTES, MAX_PDF_PAGES, type SupportedDocumentKind } from './types.ts';

export { PdfValidationError, type ExtractedChunkDraft };

export interface ValidatedDocumentContent {
  kind: SupportedDocumentKind;
  pageCount: number;
  totalChars: number;
  chunks: ExtractedChunkDraft[];
  visualPages: number[];
}

export function getDocumentKind(fileName: string): SupportedDocumentKind | null {
  const ext = path.extname((fileName || '').trim()).toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'pdf';
    case '.xlsx':
      return 'xlsx';
    case '.xls':
      return 'xls';
    case '.csv':
      return 'csv';
    case '.txt':
      return 'txt';
    default:
      return null;
  }
}

export function getDocumentMimeType(kind: SupportedDocumentKind): string {
  switch (kind) {
    case 'pdf':
      return 'application/pdf';
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'xls':
      return 'application/vnd.ms-excel';
    case 'csv':
      return 'text/csv; charset=utf-8';
    case 'txt':
      return 'text/plain; charset=utf-8';
  }
}

function hasPdfHeader(buffer: Buffer): boolean {
  const headerSlice = buffer
    .subarray(0, Math.min(1024, buffer.length))
    .toString('latin1');
  return headerSlice.includes('%PDF-');
}

export function decodeTextBuffer(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3));
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    // Swap bytes to decode UTF-16BE cleanly
    const body = buffer.subarray(2);
    const swapped = Buffer.allocUnsafe(body.length - (body.length % 2));
    for (let i = 0; i + 1 < body.length; i += 2) {
      swapped[i] = body[i + 1];
      swapped[i + 1] = body[i];
    }
    return new TextDecoder('utf-16le').decode(swapped);
  }

  // Reject binary files disguised as .txt or .csv (excessive NUL bytes)
  const probeLen = Math.min(4096, buffer.length);
  let nulCount = 0;
  for (let i = 0; i < probeLen; i += 1) {
    if (buffer[i] === 0) nulCount += 1;
  }
  if (nulCount > 0) {
    throw new PdfValidationError(
      'INVALID_TEXT_FORMAT',
      'Ce fichier contient des données binaires et n’est pas un fichier texte ou CSV valide.',
      false,
    );
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const yyyy = val.getUTCFullYear();
    const mm = String(val.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(val.getUTCDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  return String(val).replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
}

function detectCsvDelimiter(sampleText: string): string {
  const candidates = [';', ',', '\t', '|'];
  const lines = sampleText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .slice(0, 12);

  if (lines.length === 0) return ';';

  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = lines.map((line) => {
      let inQuotes = false;
      let count = 0;
      for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            i += 1;
          } else {
            inQuotes = !inQuotes;
          }
        } else if (!inQuotes && ch === delim) {
          count += 1;
        }
      }
      return count;
    });

    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;
    const avg = nonZero.reduce((a, b) => a + b, 0) / lines.length;
    const minCount = Math.min(...nonZero);
    const maxCount = Math.max(...nonZero);
    const consistencyBonus = minCount === maxCount ? 2 : 0;
    const score = avg + consistencyBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestScore > 0 ? bestDelim : ';';
}

function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.replace(/\s+/g, ' ').trim());
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      row.push(field.replace(/\s+/g, ' ').trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.replace(/\s+/g, ' ').trim());
      if (row.some((c) => c.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  row.push(field.replace(/\s+/g, ' ').trim());
  if (row.some((c) => c.length > 0)) {
    rows.push(row);
  }

  return rows;
}

function formatTableRowLine(
  rowNumber: number,
  cells: string[],
  headers: string[],
): string {
  const trimmedCells = [...cells];
  while (trimmedCells.length > 0 && trimmedCells[trimmedCells.length - 1] === '') {
    trimmedCells.pop();
  }
  if (trimmedCells.length === 0) return '';

  const usableHeaders =
    headers.length > 0 &&
    headers.length <= 16 &&
    headers.some((h) => h.length > 0);

  if (usableHeaders) {
    const pairs: string[] = [];
    const maxCols = Math.max(headers.length, trimmedCells.length);
    for (let c = 0; c < maxCols; c += 1) {
      const val = (trimmedCells[c] || '').trim();
      if (!val) continue;
      const colName = (headers[c] || `Colonne ${c + 1}`).slice(0, 60);
      pairs.push(`${colName}: ${val}`);
    }
    if (pairs.length > 0) {
      return `L${rowNumber} | ${pairs.join(' | ')}`;
    }
  }

  return `L${rowNumber} | ${trimmedCells.filter(Boolean).join(' | ')}`;
}

function buildRowChunks(params: {
  rows: string[][];
  labelPrefix: string;
  fixedPageNumber?: number;
  rowsPerSection?: number;
  targetMaxChars?: number;
}): { chunks: ExtractedChunkDraft[]; totalChars: number } {
  const {
    rows,
    labelPrefix,
    fixedPageNumber,
    rowsPerSection = 40,
    targetMaxChars = 1050,
  } = params;

  if (rows.length === 0) {
    return { chunks: [], totalChars: 0 };
  }

  // First non-empty row is treated as header if there are >= 2 rows
  const headers = rows.length >= 2 ? rows[0] : [];
  const headerPreview = headers.filter(Boolean).join(' | ');
  const chunks: ExtractedChunkDraft[] = [];
  let totalChars = 0;

  let currentLines: string[] = [];
  let currentChars = 0;
  let chunkStartRow = 1;
  let chunkEndRow = 1;

  const flushChunk = () => {
    if (currentLines.length === 0) return;
    const rangeLabel =
      chunkStartRow === chunkEndRow
        ? `Ligne ${chunkStartRow}`
        : `Lignes ${chunkStartRow}–${chunkEndRow}`;
    const headerBanner = headerPreview
      ? `[${labelPrefix} · ${rangeLabel}]\nEn-têtes : ${headerPreview}`
      : `[${labelPrefix} · ${rangeLabel}]`;
    const body = currentLines.join('\n');
    const text = `${headerBanner}\n${body}`;
    totalChars += text.replace(/\s+/g, '').length;

    const firstSection =
      fixedPageNumber ??
      Math.min(MAX_PDF_PAGES, Math.floor((chunkStartRow - 1) / rowsPerSection) + 1);
    const lastSection =
      fixedPageNumber ??
      Math.min(MAX_PDF_PAGES, Math.floor((chunkEndRow - 1) / rowsPerSection) + 1);

    chunks.push({
      chunkIndex: chunks.length,
      chunkType: 'text',
      text,
      firstPage: Math.max(1, firstSection),
      lastPage: Math.max(Math.max(1, firstSection), lastSection),
    });

    currentLines = [];
    currentChars = 0;
  };

  for (let i = 0; i < rows.length; i += 1) {
    const rowNumber = i + 1;
    // Skip duplicating header row alone when headers are already repeated in banner (if multiple rows exist)
    if (i === 0 && rows.length >= 2 && headerPreview.length > 0) {
      continue;
    }

    const line = formatTableRowLine(rowNumber, rows[i], headers);
    if (!line) continue;

    // Split unusually long single row lines so embeddings never overflow
    const safeLine = line.length > 1800 ? `${line.slice(0, 1800)}…` : line;

    if (currentLines.length > 0 && currentChars + safeLine.length + 1 > targetMaxChars) {
      flushChunk();
    }

    if (currentLines.length === 0) {
      chunkStartRow = rowNumber;
    }
    currentLines.push(safeLine);
    currentChars += safeLine.length + 1;
    chunkEndRow = rowNumber;
  }

  flushChunk();

  // Edge case: only 1 row in table (header-only file)
  if (chunks.length === 0 && headerPreview.length > 0) {
    const text = `[${labelPrefix} · Ligne 1]\n${headerPreview}`;
    totalChars += text.replace(/\s+/g, '').length;
    const pageNum = fixedPageNumber ?? 1;
    chunks.push({
      chunkIndex: 0,
      chunkType: 'text',
      text,
      firstPage: pageNum,
      lastPage: pageNum,
    });
  }

  return { chunks, totalChars };
}

function extractSpreadsheet(
  buffer: Buffer,
  kind: 'xlsx' | 'xls',
): ValidatedDocumentContent {
  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(buffer, {
      type: 'buffer',
      cellDates: true,
      WTF: false,
    });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    if (msg.includes('password') || msg.includes('encrypt')) {
      throw new PdfValidationError(
        'EXCEL_LOCKED',
        'Ce classeur Excel est protégé par un mot de passe. Déverrouillez-le avant de l’importer.',
        false,
      );
    }
    throw new PdfValidationError(
      'EXCEL_CORRUPTED',
      'Impossible de lire ce fichier Excel : le format semble invalide ou corrompu.',
      false,
    );
  }

  const sheetNames = Array.isArray(workbook.SheetNames) ? workbook.SheetNames : [];
  if (sheetNames.length === 0) {
    throw new PdfValidationError(
      'EXCEL_EMPTY',
      'Ce classeur Excel ne contient aucune feuille exploitable.',
      false,
    );
  }

  if (sheetNames.length > MAX_PDF_PAGES) {
    throw new PdfValidationError(
      'EXCEL_TOO_MANY_SHEETS',
      `Ce classeur contient ${sheetNames.length} feuilles, au-delà de la limite de ${MAX_PDF_PAGES} feuilles.`,
      false,
    );
  }

  const allChunks: ExtractedChunkDraft[] = [];
  let totalChars = 0;

  for (let sIdx = 0; sIdx < sheetNames.length; sIdx += 1) {
    const sheetName = sheetNames[sIdx];
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });

    const cleanedRows: string[][] = [];
    for (const rawRow of rawRows) {
      if (!Array.isArray(rawRow)) continue;
      const cells = rawRow.map(formatCellValue);
      if (cells.some((c) => c.length > 0)) {
        cleanedRows.push(cells);
      }
    }

    if (cleanedRows.length === 0) continue;

    const sheetNumber = sIdx + 1;
    const built = buildRowChunks({
      rows: cleanedRows,
      labelPrefix: `Feuille ${sheetNumber} : ${sheetName}`,
      fixedPageNumber: sheetNumber,
    });

    for (const chunk of built.chunks) {
      allChunks.push({
        ...chunk,
        chunkIndex: allChunks.length,
      });
    }
    totalChars += built.totalChars;
  }

  if (allChunks.length === 0 || totalChars === 0) {
    throw new PdfValidationError(
      'EXCEL_EMPTY_CONTENT',
      'Aucune cellule exploitable n’a été trouvée dans ce fichier Excel.',
      false,
    );
  }

  return {
    kind,
    pageCount: Math.max(1, Math.min(MAX_PDF_PAGES, sheetNames.length)),
    totalChars,
    chunks: allChunks,
    visualPages: [],
  };
}

function extractCsv(buffer: Buffer): ValidatedDocumentContent {
  const decoded = decodeTextBuffer(buffer).replace(/^\uFEFF/, '');
  const trimmed = decoded.trim();
  if (!trimmed) {
    throw new PdfValidationError(
      'CSV_EMPTY_CONTENT',
      'Ce fichier CSV ne contient aucune donnée exploitable.',
      false,
    );
  }

  const delimiter = detectCsvDelimiter(trimmed);
  const rows = parseCsvRows(trimmed, delimiter);
  if (rows.length === 0) {
    throw new PdfValidationError(
      'CSV_EMPTY_CONTENT',
      'Aucune ligne exploitable n’a été extraite de ce fichier CSV.',
      false,
    );
  }

  const rowsPerSection = Math.max(40, Math.ceil(rows.length / MAX_PDF_PAGES));
  const sectionCount = Math.max(
    1,
    Math.min(MAX_PDF_PAGES, Math.ceil(rows.length / rowsPerSection)),
  );

  const built = buildRowChunks({
    rows,
    labelPrefix: 'Tableau CSV',
    rowsPerSection,
  });

  if (built.chunks.length === 0) {
    throw new PdfValidationError(
      'CSV_EMPTY_CONTENT',
      'Aucune donnée exploitable n’a été extraite de ce fichier CSV.',
      false,
    );
  }

  return {
    kind: 'csv',
    pageCount: sectionCount,
    totalChars: built.totalChars,
    chunks: built.chunks,
    visualPages: [],
  };
}

function splitLongTextLine(line: string, maxLen: number, overlap: number): string[] {
  if (line.length <= maxLen) return [line];
  const parts: string[] = [];
  let start = 0;
  while (start < line.length) {
    let end = Math.min(start + maxLen, line.length);
    if (end < line.length) {
      const lastSpace = line.lastIndexOf(' ', end);
      if (lastSpace > start + Math.floor(maxLen * 0.5)) {
        end = lastSpace;
      }
    }
    const slice = line.slice(start, end).trim();
    if (slice) parts.push(slice);
    if (end >= line.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return parts;
}

function extractTxt(buffer: Buffer): ValidatedDocumentContent {
  const decoded = decodeTextBuffer(buffer)
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const nonWsCount = decoded.replace(/\s+/g, '').length;
  if (nonWsCount === 0) {
    throw new PdfValidationError(
      'TXT_EMPTY_CONTENT',
      'Ce fichier texte est vide ou ne contient aucun caractère exploitable.',
      false,
    );
  }

  // Group lines into logical sections (matches TXT viewer sections, capped at MAX_PDF_PAGES)
  const rawLines = decoded.split('\n');
  const approxSectionChars = Math.max(3500, Math.ceil(decoded.length / MAX_PDF_PAGES));
  const sections: Array<{ sectionNumber: number; text: string }> = [];
  let currentSecLines: string[] = [];
  let currentSecLen = 0;

  for (const line of rawLines) {
    if (
      currentSecLines.length > 0 &&
      currentSecLen + line.length + 1 > approxSectionChars &&
      sections.length < MAX_PDF_PAGES - 1
    ) {
      sections.push({
        sectionNumber: sections.length + 1,
        text: currentSecLines.join('\n').trim(),
      });
      currentSecLines = [];
      currentSecLen = 0;
    }
    currentSecLines.push(line);
    currentSecLen += line.length + 1;
  }
  if (currentSecLines.length > 0) {
    sections.push({
      sectionNumber: sections.length + 1,
      text: currentSecLines.join('\n').trim(),
    });
  }

  const targetMaxChars = 1100;
  const overlapChars = 180;
  const segments: Array<{ sectionNumber: number; text: string }> = [];

  for (const sec of sections) {
    const paragraphs = sec.text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
    for (const para of paragraphs) {
      const subParts = splitLongTextLine(para, targetMaxChars, overlapChars);
      for (const part of subParts) {
        segments.push({ sectionNumber: sec.sectionNumber, text: part });
      }
    }
  }

  const chunks: ExtractedChunkDraft[] = [];
  let currentText = '';
  let firstPage: number | undefined;
  let lastPage: number | undefined;

  for (const seg of segments) {
    const candidate = currentText ? `${currentText}\n\n${seg.text}` : seg.text;
    if (currentText && candidate.length > targetMaxChars) {
      chunks.push({
        chunkIndex: chunks.length,
        chunkType: 'text',
        text: currentText.trim(),
        firstPage,
        lastPage,
      });
      const tail = currentText.slice(-overlapChars).trim();
      if (tail.length > 40 && lastPage !== undefined) {
        currentText = `${tail}\n\n${seg.text}`;
        firstPage = Math.min(lastPage, seg.sectionNumber);
        lastPage = Math.max(lastPage, seg.sectionNumber);
      } else {
        currentText = seg.text;
        firstPage = seg.sectionNumber;
        lastPage = seg.sectionNumber;
      }
    } else {
      currentText = candidate;
      firstPage =
        firstPage === undefined ? seg.sectionNumber : Math.min(firstPage, seg.sectionNumber);
      lastPage =
        lastPage === undefined ? seg.sectionNumber : Math.max(lastPage, seg.sectionNumber);
    }
  }

  if (currentText.trim()) {
    chunks.push({
      chunkIndex: chunks.length,
      chunkType: 'text',
      text: currentText.trim(),
      firstPage: firstPage ?? 1,
      lastPage: lastPage ?? 1,
    });
  }

  return {
    kind: 'txt',
    pageCount: Math.max(1, Math.min(MAX_PDF_PAGES, sections.length)),
    totalChars: nonWsCount,
    chunks,
    visualPages: [],
  };
}

export function validateRestoredDocumentQuick(
  buffer: Buffer,
  fileName: string,
): { valid: boolean; kind: SupportedDocumentKind | null; errorCode?: string; errorMessage?: string } {
  if (!buffer || buffer.length === 0 || buffer.length > MAX_PDF_BYTES) {
    return {
      valid: false,
      kind: null,
      errorCode: 'INVALID_FILE_BINARY',
      errorMessage: 'Fichier restauré absent ou hors limite de taille (20 Mo max).',
    };
  }

  let kind = getDocumentKind(fileName);
  if (!kind && hasPdfHeader(buffer)) {
    kind = 'pdf';
  }

  if (!kind) {
    return {
      valid: false,
      kind: null,
      errorCode: 'UNSUPPORTED_FILE_FORMAT',
      errorMessage:
        'Format non pris en charge. Formats acceptés : PDF, Excel (.xlsx, .xls), CSV et TXT.',
    };
  }

  if (kind === 'pdf' && !hasPdfHeader(buffer)) {
    return {
      valid: false,
      kind,
      errorCode: 'INVALID_PDF_FORMAT',
      errorMessage: 'Le fichier restauré n’est pas un PDF valide.',
    };
  }

  if (kind === 'csv' || kind === 'txt') {
    try {
      decodeTextBuffer(buffer);
    } catch {
      return {
        valid: false,
        kind,
        errorCode: 'INVALID_TEXT_FORMAT',
        errorMessage: 'Le fichier restauré n’est pas un fichier texte ou CSV valide.',
      };
    }
  }

  return { valid: true, kind };
}

export async function validateAndExtractDocument(
  buffer: Buffer,
  fileName: string,
): Promise<ValidatedDocumentContent> {
  if (!buffer || buffer.length === 0) {
    throw new PdfValidationError('DOCUMENT_EMPTY_FILE', 'Le fichier envoyé est vide.', false);
  }
  if (buffer.length > MAX_PDF_BYTES) {
    throw new PdfValidationError(
      'DOCUMENT_TOO_LARGE',
      'Le document dépasse la limite autorisée de 20 Mo.',
      false,
    );
  }

  let kind = getDocumentKind(fileName);
  if (!kind && hasPdfHeader(buffer)) {
    kind = 'pdf';
  }

  if (!kind) {
    throw new PdfValidationError(
      'UNSUPPORTED_FILE_FORMAT',
      'Format non pris en charge. Formats acceptés : PDF (.pdf), Excel (.xlsx, .xls), CSV (.csv) et Texte (.txt).',
      false,
    );
  }

  switch (kind) {
    case 'pdf': {
      const pdfContent = await validateAndExtractPdf(buffer);
      return {
        kind: 'pdf',
        pageCount: pdfContent.pageCount,
        totalChars: pdfContent.totalChars,
        chunks: pdfContent.chunks,
        visualPages: pdfContent.visualPages,
      };
    }
    case 'xlsx':
    case 'xls':
      return extractSpreadsheet(buffer, kind);
    case 'csv':
      return extractCsv(buffer);
    case 'txt':
      return extractTxt(buffer);
  }
}

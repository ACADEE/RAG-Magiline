import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { getPageImagePath } from './store.ts';
import { MAX_PDF_PAGES } from './types.ts';

const execFileAsync = promisify(execFile);

export async function ensurePageImage(
  ownerUid: string,
  documentId: string,
  pdfPath: string,
  pageNumber: number,
): Promise<string> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_PDF_PAGES) {
    throw new Error('INVALID_PAGE_NUMBER');
  }

  const outPath = getPageImagePath(ownerUid, documentId, pageNumber);
  if (fs.existsSync(outPath)) {
    return outPath;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  await execFileAsync(
    '/usr/bin/gs',
    [
      '-dSAFER',
      '-dBATCH',
      '-dNOPAUSE',
      '-dQUIET',
      '-sDEVICE=png16m',
      '-r135',
      `-dFirstPage=${pageNumber}`,
      `-dLastPage=${pageNumber}`,
      `-sOutputFile=${outPath}`,
      pdfPath,
    ],
    { timeout: 20000 },
  );

  if (!fs.existsSync(outPath)) {
    throw new Error('PAGE_RENDER_FAILED');
  }

  return outPath;
}

export async function renderVisualPagesBatch(
  ownerUid: string,
  documentId: string,
  pdfPath: string,
  pageNumbers: number[],
  signal?: AbortSignal,
): Promise<Array<{ pageNumber: number; imagePath: string }>> {
  const uniquePages = Array.from(new Set(pageNumbers))
    .filter((p) => Number.isInteger(p) && p >= 1 && p <= MAX_PDF_PAGES)
    .slice(0, 20);

  const results: Array<{ pageNumber: number; imagePath: string }> = [];
  const concurrency = 3;

  for (let i = 0; i < uniquePages.length; i += concurrency) {
    if (signal?.aborted) {
      throw new Error('IMPORT_ABORTED');
    }
    const batch = uniquePages.slice(i, i + concurrency);
    const rendered = await Promise.all(
      batch.map(async (pageNumber) => {
        try {
          const imagePath = await ensurePageImage(ownerUid, documentId, pdfPath, pageNumber);
          return { pageNumber, imagePath };
        } catch {
          return null;
        }
      }),
    );
    for (const item of rendered) {
      if (item) results.push(item);
    }
  }

  return results;
}

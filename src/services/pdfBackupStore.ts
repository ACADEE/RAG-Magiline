const DB_NAME = 'sav_magiline_pdf_store';
const DB_VERSION = 1;
const STORE_NAME = 'documents';

export interface LocalPdfBackupRecord {
  key: string;
  ownerUid: string;
  documentId: string;
  pdfBytes: ArrayBuffer;
  indexSnapshotGz?: ArrayBuffer;
  updatedAt: number;
}

function makeKey(ownerUid: string, documentId: string): string {
  return `${ownerUid}:${documentId}`;
}

function toArrayBuffer(value: unknown): ArrayBuffer | null {
  if (!value) return null;
  if (value instanceof ArrayBuffer) {
    return value.byteLength > 0 ? value.slice(0) : null;
  }
  if (ArrayBuffer.isView(value)) {
    const view = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (view.byteLength === 0) return null;
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy.buffer;
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'byteLength' in value &&
    typeof (value as { byteLength: unknown }).byteLength === 'number' &&
    (value as { byteLength: number }).byteLength > 0
  ) {
    try {
      const view = new Uint8Array(value as ArrayBuffer);
      const copy = new Uint8Array(view.byteLength);
      copy.set(view);
      return copy.buffer;
    } catch {
      return null;
    }
  }
  return null;
}

function openBackupDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const request = window.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function savePdfToLocalStore(
  ownerUid: string,
  documentId: string,
  pdfBuffer: ArrayBuffer,
): Promise<boolean> {
  const db = await openBackupDb();
  if (!db) return false;
  const copy = pdfBuffer.slice(0);
  return new Promise<boolean>((resolve) => {
    let saved = false;
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const key = makeKey(ownerUid, documentId);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const existing = getReq.result as LocalPdfBackupRecord | undefined;
        const record: LocalPdfBackupRecord = {
          key,
          ownerUid,
          documentId,
          pdfBytes: copy,
          indexSnapshotGz: existing?.indexSnapshotGz,
          updatedAt: Date.now(),
        };
        const putReq = store.put(record);
        putReq.onsuccess = () => {
          saved = true;
        };
      };
      getReq.onerror = () => {
        const record: LocalPdfBackupRecord = {
          key,
          ownerUid,
          documentId,
          pdfBytes: copy,
          updatedAt: Date.now(),
        };
        const putReq = store.put(record);
        putReq.onsuccess = () => {
          saved = true;
        };
      };
      tx.oncomplete = () => {
        db.close();
        resolve(saved);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    } catch {
      db.close();
      resolve(false);
    }
  });
}

export async function saveIndexSnapshotToLocalStore(
  ownerUid: string,
  documentId: string,
  indexSnapshotGz: ArrayBuffer,
): Promise<void> {
  const db = await openBackupDb();
  if (!db) return;
  const copy = indexSnapshotGz.slice(0);
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const key = makeKey(ownerUid, documentId);
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const existing = getReq.result as LocalPdfBackupRecord | undefined;
        const existingPdf = toArrayBuffer(existing?.pdfBytes);
        if (!existingPdf) return;
        store.put({
          key,
          ownerUid,
          documentId,
          pdfBytes: existingPdf,
          indexSnapshotGz: copy,
          updatedAt: Date.now(),
        } satisfies LocalPdfBackupRecord);
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function getPdfBackupFromLocalStore(
  ownerUid: string,
  documentId: string,
): Promise<{ pdfBuffer: ArrayBuffer; indexSnapshotGz?: ArrayBuffer } | null> {
  const db = await openBackupDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(makeKey(ownerUid, documentId));
      req.onsuccess = () => {
        const rec = req.result as LocalPdfBackupRecord | undefined;
        db.close();
        const pdfBuffer = toArrayBuffer(rec?.pdfBytes);
        if (!pdfBuffer) {
          resolve(null);
          return;
        }
        const indexSnapshotGz = toArrayBuffer(rec?.indexSnapshotGz) || undefined;
        resolve({ pdfBuffer, indexSnapshotGz });
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export async function deletePdfBackupFromLocalStore(
  ownerUid: string,
  documentId: string,
): Promise<void> {
  const db = await openBackupDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(makeKey(ownerUid, documentId));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

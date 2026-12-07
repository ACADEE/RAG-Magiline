/**
 * Payload-First Security Spec & Verification Matrix for FolioRAG Firestore Rules.
 * Validates the "Dirty Dozen" adversarial payloads against blueprint constraints.
 */

export interface SecurityTestCase {
  name: string;
  collection: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  expected: 'PERMISSION_DENIED' | 'ALLOWED';
  payload?: Record<string, unknown>;
}

export const DIRTY_DOZEN_CASES: SecurityTestCase[] = [
  {
    name: '1. Identity Spoofing on PdfDocument create',
    collection: '/documents/doc_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { ownerUid: 'other-user-uid', documentId: 'doc_01' },
  },
  {
    name: '2. Unverified email write attempt',
    collection: '/documents/doc_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '3. Shadow field injection (isAdmin)',
    collection: '/documents/doc_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { isAdmin: true },
  },
  {
    name: '4. Invalid document ID poisoning',
    collection: '/documents/invalid$id..',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '5. Unfiltered collection list query',
    collection: '/documents',
    operation: 'list',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '6. Cross-tenant conversation creation under victim document',
    collection: '/documents/victim_doc/conversations/conv_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '7. Owner transfer attempt on update',
    collection: '/documents/doc_01',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    payload: { ownerUid: 'attacker_uid' },
  },
  {
    name: '8. Client-spoofed createdAt timestamp',
    collection: '/documents/doc_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { createdAt: '2020-01-01T00:00:00Z' },
  },
  {
    name: '9. Terminal DELETED state resurrection',
    collection: '/documents/doc_deleted',
    operation: 'update',
    expected: 'PERMISSION_DENIED',
    payload: { status: 'READY' },
  },
  {
    name: '10. Oversized fileSizeBytes or pageCount exceeding policy',
    collection: '/documents/doc_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { fileSizeBytes: 52428800, pageCount: 350 },
  },
  {
    name: '11. Oversized sources array on ChatMessage',
    collection: '/documents/doc_01/conversations/conv_01/messages/msg_01',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { sources: new Array(15).fill({ id: 1, fileName: 'a.pdf', excerpt: 'x' }) },
  },
  {
    name: '12. Unauthenticated read of private document',
    collection: '/documents/doc_01',
    operation: 'get',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '13. Cross-tenant pdfParts write under victim document',
    collection: '/documents/victim_doc/pdfParts/0',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
  },
  {
    name: '14. Oversized pdfParts binary slice (> 700 KB)',
    collection: '/documents/doc_01/pdfParts/0',
    operation: 'create',
    expected: 'PERMISSION_DENIED',
    payload: { partIndex: 0, totalParts: 1, payloadSizeBytes: 900000 },
  },
];

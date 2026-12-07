# Security Specification — FolioRAG

## 1. Data Invariants

1. **Strict Document Ownership**: Every `PdfDocument` in `/documents/{documentId}` must have `ownerUid == request.auth.uid` with `request.auth.token.email_verified == true`. No user can read, list, create, update, or delete another user's document.
2. **Parent-Derived Subcollection Access (Master Gate)**: Every `Conversation` and `ChatMessage` must reference an existing parent `PdfDocument` whose `ownerUid == request.auth.uid` and whose `status` is not `DELETED`.
3. **Immutable Identity & Temporal Integrity**: `documentId`, `conversationId`, `messageId`, `ownerUid`, and `createdAt` are immutable after creation; `createdAt` and `updatedAt` must equal `request.time`.
4. **Terminal State Locking**: Once a `PdfDocument` reaches `status == "DELETED"`, no further updates are permitted. Once `status == "DELETING"`, it may only transition to `"DELETED"`.
5. **Bounded Payloads & Strict Schemas**: Every string, ID, enum, binary slice (`<= 700 KB`), and `sources` citation array is strictly bounded by type, regex, and max length matching `firebase-blueprint.json`. Shadow fields are rejected via `hasOnly`.
6. **Persistent PDF Binary Isolation**: Every `PdfBinaryPart` in `/documents/{documentId}/pdfParts/{partId}` is immutable (`allow update: if false`), requires `ownsParentDocument(documentId)`, verifies `ownerUid == request.auth.uid`, and enforces `partIndex < totalParts <= 64`.

## 2. The "Dirty Dozen" Adversarial Payloads

1. **Identity Spoofing on Create**: Creating `/documents/doc1` with `ownerUid: "victim_uid"` while authenticated as `"attacker_uid"`. -> Expected: `PERMISSION_DENIED`.
2. **Unverified Email Bypass**: Creating `/documents/doc1` when `request.auth.token.email_verified == false`. -> Expected: `PERMISSION_DENIED`.
3. **Shadow Field Injection**: Creating `/documents/doc1` with an extra key `isAdmin: true` or `bypassQuota: true`. -> Expected: `PERMISSION_DENIED`.
4. **ID Poisoning**: Creating `/documents/..%2Fadmin` or a 500-char document ID failing `^[a-zA-Z0-9_\-]+$`. -> Expected: `PERMISSION_DENIED`.
5. **Cross-Tenant List Scraping**: Listing `/documents` without scoping `where('ownerUid', '==', uid)`. -> Expected: `PERMISSION_DENIED`.
6. **Cross-Tenant Subcollection Access**: Creating `/documents/victimDoc/pdfParts/0` or `/conversations/victimConv/messages/msg1` when parent `ownerUid != request.auth.uid`. -> Expected: `PERMISSION_DENIED`.
7. **Owner Transfer on Update**: Updating `/documents/doc1` to change `ownerUid` or `documentId`. -> Expected: `PERMISSION_DENIED`.
8. **Client-Spoofed Timestamp**: Creating `/documents/doc1` with `createdAt` set to a past client timestamp instead of `request.time`. -> Expected: `PERMISSION_DENIED`.
9. **Terminal State Resurrection**: Updating `/documents/doc1` from `status: "DELETED"` back to `status: "READY"`. -> Expected: `PERMISSION_DENIED`.
10. **Oversized File Size / Page Limit / Binary Part Bypass**: Creating `/documents/doc1` with `fileSizeBytes: 50000000` (> 20 MB) or `/documents/doc1/pdfParts/0` with `payload.size() > 700000`. -> Expected: `PERMISSION_DENIED`.
11. **Oversized Citation Array Poisoning**: Creating a `ChatMessage` with 50 elements in `sources` or a 10KB `fileName`. -> Expected: `PERMISSION_DENIED`.
12. **Blanket Unauthenticated Read**: Reading `/documents/doc1` or `/test/connection` writes without `request.auth`. -> Expected: `PERMISSION_DENIED`.

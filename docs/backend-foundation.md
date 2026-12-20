# Backend foundation — architecture decision record

Status: design only; no backend provider or credentials have been configured.

## Current verified baseline

The current 0.2.0 client is a React + TypeScript + Vite application. Its storage adapter uses IndexedDB in the browser. The current attachment handler stores only file metadata; it does not persist file bytes, upload files, or transcribe audio. There is no server authentication, server database, private object storage, or cross-device sync.

## Target service boundaries

The production system must keep the browser untrusted. The browser may hold a short-lived authenticated session, but database credentials, service-role keys, transcription keys, and privileged storage credentials must remain server-side.

Proposed logical components:

1. Identity/session service — sign-in, sign-out, session renewal, account deletion.
2. Memory API — validates ownership and input for every read/write; never trusts a client-supplied owner ID.
3. PostgreSQL — relational source of truth with owner-scoped access controls.
4. Private object storage — opaque object keys, size/type checks, signed short-lived downloads.
5. Processing worker — asynchronous document/audio jobs with retry state and idempotency keys.
6. Retrieval service — lexical search first; semantic retrieval only after model/provider and privacy approval.
7. Audit trail — security-relevant metadata only; never log memory contents, tokens, or secrets.

## Logical data model

- users: identity provider subject and account lifecycle metadata.
- memories: owner, kind, title, text, source URL, category, created/updated timestamps, archive/deletion state.
- attachments: owner, memory, private object key, detected MIME type, byte size, checksum, scan status.
- transcripts: attachment, language, provider/version, processing status, transcript text, correction metadata.
- categories and tags: owner-scoped labels; memory-tag join table.
- memory_relations: owner-scoped directed or undirected links between memories.
- processing_jobs: job type, state, attempts, retry time, safe error code, idempotency key.
- audit_events: actor, action, target, timestamp, minimal metadata.

Every user-owned row must have an owner foreign key and database-enforced isolation. All joins and storage operations must verify the same owner. A guessed UUID must never grant access.

## Security invariants

- No database or privileged storage secret in frontend code or Git.
- Authorization is enforced by the API and database, not by UI visibility.
- Private attachments are never publicly readable by default.
- Validate actual file signatures/MIME, not filename extension alone; enforce size limits and malware scanning before processing.
- Use parameterized queries, output encoding, CSRF protection appropriate to the session model, and per-user/IP rate limits.
- Deletion must cover database rows, objects, derived transcripts, embeddings, and queued jobs according to a documented retention policy.
- Backups must be encrypted and restoration tested.
- External AI/transcription processing is disabled until provider, retention terms, data region, cost, and explicit user consent are approved.

## Decisions intentionally not made yet

The repository does not contain a configured backend provider, hosting target, production secrets, or a confirmed account model. Therefore this change does not invent a live Supabase/Firebase/AWS project or claim authentication, database isolation, uploads, transcription, or deployment are operational. Provider selection must be made before writing provider-specific migrations or client integration.

## Migration sequence

1. Select identity/database/storage provider and hosting region.
2. Implement schema and migrations with row-level ownership policies; test cross-account access denial.
3. Implement server API and session lifecycle.
4. Replace IndexedDB-only persistence behind the existing storage boundary; retain explicit local/offline behavior if required.
5. Implement private attachment upload/download and lifecycle deletion.
6. Add background jobs and provider adapters for transcription.
7. Add source-grounded search and evidence-linked answers.
8. Run unit, integration, E2E, security, backup/restore, and mobile RTL tests before staging.

## Acceptance gates

A backend feature is not complete until automated tests prove:
- user A cannot read, update, delete, or download user B's memory or attachment by changing IDs;
- unauthenticated requests cannot access private data;
- upload rejects spoofed MIME, oversized, and disallowed files;
- signed links expire and do not expose bucket paths or permanent access;
- job retries are idempotent and failures are visible;
- deletion and export include all applicable dependent records;
- no secrets or private content appear in logs or build artifacts.

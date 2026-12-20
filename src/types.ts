export type MemoryKind = 'note' | 'link' | 'document' | 'audio' | 'image' | 'video';

export interface Attachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  kind: string;
  extractStatus: string | null;
  createdAt: string;
}

export interface Memory {
  id: string;
  title: string;
  content: string;
  kind: MemoryKind;
  category: string;
  sourceUrl: string | null;
  occurredAt: string | null;
  occurredPrecision: string | null;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  deletedAt?: string | null;
  pinned: boolean;
  favorite: boolean;
  summary: string | null;
  aiStatus: string | null;
  tags: string[];
  attachments: Attachment[];
}

export interface TranscriptSegment {
  start: number | null;
  end: number | null;
  text: string;
}

export interface Transcript {
  id: string;
  attachmentId: string;
  status: string;
  text: string | null;
  segments: TranscriptSegment[];
  model: string;
  language: string | null;
  updatedAt: string;
}

export interface Entity {
  id: string;
  type: string;
  value: string;
  source: string;
  confidence: number;
}

export interface Relation {
  id: string;
  kind: string;
  note: string | null;
  toMemoryId: string;
  title: string;
}

export interface MemoryDetailResponse {
  memory: Memory;
  entities: Entity[];
  relations: Relation[];
  transcripts: Transcript[];
}

export interface SearchResult {
  memoryId: string;
  title: string;
  kind: string;
  category: string;
  sourceUrl: string | null;
  occurredAt: string | null;
  occurredPrecision: string | null;
  recordedAt: string;
  summary: string | null;
  archived: boolean;
  snippet: string;
  score: number;
  lexicalScore: number;
  semanticScore: number;
  matchedIn: 'both' | 'text' | 'meaning';
}

export interface SearchResponse {
  query: string;
  mode: string;
  results: SearchResult[];
  counts: { lexical: number; semantic: number };
  semantic: { available: boolean; model?: string; reason?: string };
}

export interface AskResponse {
  answer: string;
  grounded: boolean;
  citations: { memoryId: string; title: string }[];
  contextCount: number;
  model?: string;
}

export interface Stats {
  counts: {
    memories: number;
    archived: number;
    favorites: number;
    trashed: number;
    attachments: number;
    bytes: number;
    transcripts: number;
    entities: number;
    relations: number;
    chunks: number;
    pendingJobs: number;
    failedJobs: number;
  };
  categories: { category: string; n: number }[];
  recent: { id: string; title: string; updated_at: string }[];
  storageDriver: string;
}

export interface TimelineResponse {
  events: {
    id: string;
    title: string;
    kind: string;
    category: string;
    occurredAt: string | null;
    occurredPrecision: string | null;
    recordedAt: string;
    summary: string | null;
    decisions: number;
  }[];
  decisions: {
    id: string;
    type: string;
    value: string;
    memoryId: string;
    memoryTitle: string;
    occurredAt: string | null;
    recordedAt: string;
  }[];
  possibleConflicts: { entityId: string; type: string; value: string; memoryId: string }[];
}

export interface FileRow {
  id: string;
  memoryId: string;
  memoryTitle: string;
  filename: string;
  mime: string;
  size: number;
  kind: string;
  extractStatus: string | null;
  transcriptStatus: string | null;
  createdAt: string;
}

export interface Device {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
}

export interface Invite {
  id: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  state: string;
}

export interface Job {
  id: string;
  type: string;
  targetId: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SessionInfo {
  authenticated: boolean;
  enrolled?: boolean;
  user?: { id: string; name: string };
  device?: { id: string; label: string };
  devices?: number;
}

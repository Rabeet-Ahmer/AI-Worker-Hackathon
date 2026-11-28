import { env } from "cloudflare:workers";
import { z } from "zod";

export const NOTE_CATEGORIES = [
  "account",
  "follow_up",
  "pricing",
  "issue",
  "general",
] as const;

export const noteCategorySchema = z.enum(NOTE_CATEGORIES, {
  error: `Category must be one of: ${NOTE_CATEGORIES.join(", ")}.`,
});

export const noteIdSchema = z
  .string()
  .trim()
  .uuid("Note ID must be a valid UUID. Call list_notes to find valid note IDs.");

export type NoteCategory = z.infer<typeof noteCategorySchema>;

export interface NoteSummary {
  id: string;
  title: string;
  category: NoteCategory;
  createdAt: string;
}

export interface NoteRecord extends NoteSummary {
  body: string;
}

export interface ListNotesOptions {
  category?: NoteCategory;
  limit: number;
  cursor?: string;
}

export interface ListNotesResult {
  notes: NoteSummary[];
  hasMore: boolean;
  nextCursor?: string;
}

export type NotesStoreErrorCode =
  | "STORAGE_UNAVAILABLE"
  | "INVALID_CURSOR"
  | "CORRUPTED_NOTE"
  | "STORAGE_ERROR";

/** Typed domain error whose message is safe and actionable for the model to recover from. */
export class NotesStoreError extends Error {
  readonly code: NotesStoreErrorCode;

  constructor(code: NotesStoreErrorCode, message: string) {
    super(message);
    this.name = "NotesStoreError";
    this.code = code;
  }
}

const NOTE_KEY_PREFIX = "note:";

const noteSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  category: noteCategorySchema,
  createdAt: z.string(),
});

const noteRecordSchema = noteSummarySchema.extend({
  body: z.string(),
});

function noteKey(id: string): string {
  return `${NOTE_KEY_PREFIX}${id}`;
}

function getNotesKv(): KVNamespace {
  if (!env.NOTES) {
    throw new NotesStoreError(
      "STORAGE_UNAVAILABLE",
      "Notes storage (NOTES KV binding) is not configured. Check wrangler.jsonc and retry.",
    );
  }
  return env.NOTES;
}

function parseNoteRecord(raw: string, idOrKey: string): NoteRecord {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new NotesStoreError(
      "CORRUPTED_NOTE",
      `Stored data for note "${idOrKey}" is not valid JSON. Call list_notes to inspect other notes or delete_note to remove the corrupted entry.`,
    );
  }

  const validated = noteRecordSchema.safeParse(parsed);
  if (!validated.success) {
    throw new NotesStoreError(
      "CORRUPTED_NOTE",
      `Stored data for note "${idOrKey}" has an unexpected format. Call list_notes to inspect other notes.`,
    );
  }

  return validated.data;
}

async function readNoteByKey(kv: KVNamespace, key: string, idOrKey: string): Promise<NoteRecord | null> {
  let raw: string | null;
  try {
    raw = await kv.get(key, "text");
  } catch {
    throw new NotesStoreError(
      "STORAGE_ERROR",
      `Failed to read note "${idOrKey}" from Workers KV. Retry the call.`,
    );
  }

  if (raw === null) {
    return null;
  }

  return parseNoteRecord(raw, idOrKey);
}

async function listKvPage(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<KVNamespaceListResult<NoteSummary, string>> {
  try {
    return await kv.list<NoteSummary>({
      prefix: NOTE_KEY_PREFIX,
      limit,
      cursor,
    });
  } catch {
    if (cursor !== undefined) {
      throw new NotesStoreError(
        "INVALID_CURSOR",
        "Invalid or expired pagination cursor. Call list_notes without cursor to start from the first page.",
      );
    }
    throw new NotesStoreError(
      "STORAGE_ERROR",
      "Unable to list notes from Workers KV right now. Retry list_notes.",
    );
  }
}

/** Creates and persists a new note in Workers KV with summary metadata for fast listing. */
export async function createNote(input: {
  title: string;
  body: string;
  category: NoteCategory;
}): Promise<NoteRecord> {
  const note: NoteRecord = {
    id: crypto.randomUUID(),
    title: input.title,
    category: input.category,
    body: input.body,
    createdAt: new Date().toISOString(),
  };

  const metadata: NoteSummary = {
    id: note.id,
    title: note.title,
    category: note.category,
    createdAt: note.createdAt,
  };

  try {
    await getNotesKv().put(noteKey(note.id), JSON.stringify(note), { metadata });
  } catch (error) {
    if (error instanceof NotesStoreError) {
      throw error;
    }
    throw new NotesStoreError(
      "STORAGE_ERROR",
      "Failed to save the note to Workers KV. Retry create_note.",
    );
  }

  return note;
}

/** Fetches a single note by UUID from Workers KV, or returns `null` if it does not exist. */
export async function getNote(id: string): Promise<NoteRecord | null> {
  return readNoteByKey(getNotesKv(), noteKey(id), id);
}

/**
 * Lists saved note summaries from Workers KV using key metadata to avoid N+1 value reads.
 * When `category` is omitted, KV's native cursor pagination maps directly to `limit`.
 */
export async function listNotes(options: ListNotesOptions): Promise<ListNotesResult> {
  const kv = getNotesKv();

  if (!options.category) {
    const page = await listKvPage(kv, options.limit, options.cursor);
    const notes = await resolveSummaries(kv, page.keys);
    return {
      notes,
      hasMore: !page.list_complete,
      ...(page.list_complete ? {} : { nextCursor: page.cursor }),
    };
  }

  // Filter across KV pages when a category is requested, bounded to protect Worker CPU/subrequest budgets.
  const collected: NoteSummary[] = [];
  let cursor = options.cursor;
  let hasMore = false;
  const maxPages = 5;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await listKvPage(kv, 100, cursor);
    const pageSummaries = await resolveSummaries(kv, page.keys);

    for (const summary of pageSummaries) {
      if (summary.category === options.category) {
        collected.push(summary);
      }
    }

    if (page.list_complete) {
      cursor = undefined;
      hasMore = false;
      break;
    }

    cursor = page.cursor;
    hasMore = true;

    if (collected.length >= options.limit) {
      break;
    }
  }

  return {
    notes: collected.slice(0, options.limit),
    hasMore: hasMore || collected.length > options.limit,
    ...(cursor !== undefined && hasMore ? { nextCursor: cursor } : {}),
  };
}

/** Fallback to reading the JSON value only if an entry lacks valid KV metadata. */
async function resolveSummaries(
  kv: KVNamespace,
  keys: Array<{ name: string; metadata?: NoteSummary }>,
): Promise<NoteSummary[]> {
  const summaries: NoteSummary[] = [];

  for (const entry of keys) {
    const parsedMeta = noteSummarySchema.safeParse(entry.metadata);
    if (parsedMeta.success) {
      summaries.push(parsedMeta.data);
      continue;
    }

    const record = await readNoteByKey(kv, entry.name, entry.name).catch(() => null);
    if (record) {
      summaries.push({
        id: record.id,
        title: record.title,
        category: record.category,
        createdAt: record.createdAt,
      });
    }
  }

  return summaries;
}

/**
 * Lists all saved note summaries across KV pages (bounded by `maxPages` to protect Worker CPU/subrequest budgets).
 * Used by `resources/list` so each note can be attached as a `note://{id}` resource.
 */
export async function listAllNoteSummaries(maxPages = 10): Promise<NoteSummary[]> {
  const kv = getNotesKv();
  const collected: NoteSummary[] = [];
  let cursor: string | undefined;

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const page = await listKvPage(kv, 100, cursor);
    const pageSummaries = await resolveSummaries(kv, page.keys);
    collected.push(...pageSummaries);

    if (page.list_complete) {
      break;
    }
    cursor = page.cursor;
  }

  return collected;
}

/** Deletes a note by UUID if present and returns the deleted record, or `null` if missing. */
export async function deleteNote(id: string): Promise<NoteRecord | null> {
  const kv = getNotesKv();
  const existing = await readNoteByKey(kv, noteKey(id), id);
  if (!existing) {
    return null;
  }

  try {
    await kv.delete(noteKey(id));
  } catch {
    throw new NotesStoreError(
      "STORAGE_ERROR",
      `Failed to delete note "${id}" from Workers KV. Retry delete_note.`,
    );
  }

  return existing;
}

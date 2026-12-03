import type { Note } from "../storage";
import type { NoteRow } from "./database.types";

export function fromRow(row: NoteRow): Note {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    deletedAt: row.deleted_at === null ? null : new Date(row.deleted_at).toISOString(),
    isPinned: row.is_pinned,
    schemaVersion: row.schema_version,
  };
}

export function noteFields(note: Note) {
  return {
    title: note.title,
    content: note.content,
    updated_at: note.updatedAt,
    deleted_at: note.deletedAt,
    is_pinned: note.isPinned,
    schema_version: note.schemaVersion,
  };
}

function tieBreaker(note: Note) {
  return JSON.stringify([note.deletedAt, note.title, note.content, note.isPinned, note.schemaVersion]);
}

// A deletion always wins over an edit. Equal timestamps sort by persisted
// fields so clients converge even if they edit within the same millisecond.
export function compareNotes(a: Note, b: Note) {
  const deletion = Number(a.deletedAt !== null) - Number(b.deletedAt !== null);
  const age = Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
  if (deletion || age) return deletion || age;
  const left = tieBreaker(a);
  const right = tieBreaker(b);
  return left === right ? 0 : left > right ? 1 : -1;
}

export function mergeAccountNotes(current: Note[], incoming: Note[]) {
  const notes = new Map(current.map((note) => [note.id, note]));
  for (const note of incoming) {
    const existing = notes.get(note.id);
    if (!existing || compareNotes(note, existing) > 0) {
      notes.set(note.id, existing ? { ...note, createdAt: existing.createdAt } : note);
    }
  }
  return [...notes.values()];
}

export function findImportableNotes(local: Note[], accountNotes: Note[]) {
  const known = new Set(accountNotes.map((note) => note.id));
  return local.filter((note) => note.deletedAt === null && !known.has(note.id) &&
    (note.title.trim() || note.content.trim()));
}

function copyFields(note: Note) {
  return JSON.stringify([note.title, note.content, note.isPinned, note.schemaVersion]);
}

export async function planLocalCopies(accountNotes: Note[], localNotes: Note[], account: string[]) {
  const local = new Map(localNotes.map((note) => [note.id, note]));
  const copies: Note[] = [];
  for (const note of accountNotes) {
    if (note.deletedAt !== null || !(note.title.trim() || note.content.trim())) continue;
    const fields = copyFields(note);
    const original = local.get(note.id);
    if (original?.deletedAt === null && copyFields(original) === fields) continue;

    // Keep the same copy ID for this version when retrying a completed export.
    const key = JSON.stringify([account, note.id, fields]);
    const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
    const id = `account-copy-${Array.from(bytes.slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    if (local.has(id)) continue;
    copies.push({ ...note, id });
  }
  return copies;
}

export type RemoteNotes = {
  list: () => Promise<NoteRow[]>;
  insert: (note: Note) => Promise<boolean>;
  update: (note: Note, previous: NoteRow) => Promise<boolean>;
};

export async function syncNotes(
  remote: RemoteNotes,
  local: { read: () => Note[]; merge: (notes: Note[]) => void },
  signal: AbortSignal,
) {
  const rows = await remote.list();
  signal.throwIfAborted();
  const remoteById = new Map(rows.map((row) => [row.id, row]));
  const localNotes = local.read();
  local.merge(rows.map(fromRow));

  let settled = true;
  for (const note of localNotes) {
    signal.throwIfAborted();
    const previous = remoteById.get(note.id);
    if (!previous) {
      if (!(await remote.insert(note))) settled = false;
    } else if (compareNotes(note, fromRow(previous)) > 0) {
      if (!(await remote.update(note, previous))) settled = false;
    }
  }
  signal.throwIfAborted();
  return settled;
}

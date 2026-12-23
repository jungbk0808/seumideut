import type { Note, NoteStore } from "../storage";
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

export type CloudState = "local" | "pending" | "offline" | "failed" | "synced";

export function cloudSyncState(note: Note, confirmed: Note | undefined, failed: Note | undefined, online: boolean): CloudState {
  if (confirmed && compareNotes(note, confirmed) === 0) return "synced";
  if (!online) return "offline";
  if (failed && compareNotes(note, failed) === 0) return "failed";
  return "pending";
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
  local: { read: () => Note[]; merge: (notes: Note[]) => void | Promise<unknown> },
  signal: AbortSignal,
  confirm?: (note: Note) => void,
) {
  const rows = await remote.list();
  signal.throwIfAborted();
  const remoteById = new Map(rows.map((row) => [row.id, row]));
  const localNotes = local.read();
  await local.merge(rows.map(fromRow));
  const visibleById = new Map(local.read().map((note) => [note.id, note]));
  for (const row of rows) {
    const remoteNote = fromRow(row);
    const visible = visibleById.get(row.id);
    if (visible && compareNotes(visible, remoteNote) === 0) confirm?.(visible);
  }

  let settled = true;
  for (const note of localNotes) {
    signal.throwIfAborted();
    const previous = remoteById.get(note.id);
    if (!previous) {
      if (await remote.insert(note)) confirm?.(note);
      else settled = false;
    } else if (compareNotes(note, fromRow(previous)) > 0) {
      if (await remote.update(note, previous)) confirm?.(note);
      else settled = false;
    }
  }
  signal.throwIfAborted();
  return settled;
}

const CLOUD_PREFIX = "cloud:";
export const cloudDisplayId = (id: string) => CLOUD_PREFIX + id;
export const cloudNoteId = (id: string) => id.startsWith(CLOUD_PREFIX) ? id.slice(CLOUD_PREFIX.length) : null;
const backupId = (id: string) => `cloud-local-${id}`;
export type LocalNoteLink = { id: string; fingerprint: string };

export async function noteFingerprint(note: Note) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(copyFields(note)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function sameNoteContent(a: Note, b: Note) {
  return a.title === b.title && a.content === b.content &&
    a.isPinned === b.isPinned && a.schemaVersion === b.schemaVersion;
}

export function desktopNoteStore(local: NoteStore, cloud: NoteStore & { links?: Record<string, LocalNoteLink> }): NoteStore {
  const localById = new Map(local.notes.map((note) => [note.id, note]));
  const hidden = new Set<string>();
  for (const note of cloud.notes) {
    if (note.deletedAt !== null) continue;
    const link = cloud.links?.[note.id];
    const original = localById.get(link?.id ?? note.id);
    if (original?.deletedAt === null && (link || sameNoteContent(note, original))) {
      hidden.add(original.id);
    }
    hidden.add(backupId(note.id));
  }
  const activeCloud = cloud.notes.map((note) => ({ ...note, id: cloudDisplayId(note.id) }));
  const notes = [...local.notes.filter((note) => !hidden.has(note.id)), ...activeCloud];
  const localSelection = local.selectedNoteId;
  const cloudSelection = cloud.selectedNoteId ? cloudDisplayId(cloud.selectedNoteId) : null;
  return {
    ...local,
    notes,
    selectedNoteId: localSelection && !hidden.has(localSelection) ? localSelection : cloudSelection,
  };
}

export async function stopCloudSync(
  cached: Note,
  remote: RemoteNotes & { get: (id: string) => Promise<NoteRow | null> },
  retain: (note: Note) => Promise<string>,
  apply: (note: Note) => Promise<unknown>,
  signal: AbortSignal,
) {
  const row = await remote.get(cached.id);
  signal.throwIfAborted();
  const current = row ? fromRow(row) : cached;
  // An edit from another device might have arrived before the confirmation.
  const newest = current.deletedAt === null && compareNotes(current, cached) > 0 ? current : cached;
  const localId = await retain({ ...newest, id: backupId(cached.id), deletedAt: null });
  signal.throwIfAborted();
  if (row?.deleted_at) {
    await apply(current);
    return localId;
  }
  const deletedAt = new Date(Math.max(Date.now(), Date.parse(newest.updatedAt) + 1)).toISOString();
  const tombstone = { ...newest, title: "", content: "", deletedAt, updatedAt: deletedAt };
  // Keep a tombstone even for a pending upload so another worker cannot publish it later.
  const removed = row ? await remote.update(tombstone, row) : await remote.insert(tombstone);
  if (!removed) throw new Error("Cloud note changed");
  signal.throwIfAborted();
  await apply(tombstone);
  return localId;
}

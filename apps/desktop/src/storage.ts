import { emit } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";

export const NOTE_STORE_SCHEMA_VERSION = 1;
export const NOTE_SCHEMA_VERSION = 1;
export const NOTE_STORE_CHANGED_EVENT = "note-store-changed";

export type Note = {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  isPinned: boolean;
  schemaVersion: number;
};

export type NoteStore = {
  schemaVersion: number;
  notes: Note[];
  selectedNoteId: string | null;
};

export type AccountNoteStore = {
  load: () => Promise<NoteStore>;
  save: (store: NoteStore) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

const BROWSER_STORE_KEY = "memo-app:note-store";

export const emptyNoteStore: NoteStore = {
  schemaVersion: NOTE_STORE_SCHEMA_VERSION,
  notes: [],
  selectedNoteId: null,
};

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toStringValue(value: unknown, fallback = "") {
  return typeof value === "string" ? value : fallback;
}

function toNullableString(value: unknown) {
  return typeof value === "string" ? value : null;
}

function normalizeNote(value: unknown): Note | null {
  if (!isRecord(value) || typeof value.id !== "string") return null;

  const now = new Date().toISOString();

  return {
    id: value.id,
    title: toStringValue(value.title),
    content: toStringValue(value.content),
    createdAt: toStringValue(value.createdAt, now),
    updatedAt: toStringValue(value.updatedAt, now),
    deletedAt: toNullableString(value.deletedAt),
    isPinned: typeof value.isPinned === "boolean" ? value.isPinned : false,
    schemaVersion: typeof value.schemaVersion === "number" &&
      Number.isInteger(value.schemaVersion) && value.schemaVersion > 0
      ? value.schemaVersion : NOTE_SCHEMA_VERSION,
  };
}

function normalizeNoteStore(value: unknown): NoteStore {
  if (!isRecord(value)) return emptyNoteStore;

  const notes = Array.isArray(value.notes)
    ? value.notes.flatMap((note) => {
        const normalizedNote = normalizeNote(note);

        return normalizedNote ? [normalizedNote] : [];
      })
    : [];
  const selectedNoteId =
    typeof value.selectedNoteId === "string" &&
    notes.some((note) => note.id === value.selectedNoteId && note.deletedAt === null)
      ? value.selectedNoteId
      : null;

  return {
    schemaVersion: NOTE_STORE_SCHEMA_VERSION,
    notes,
    selectedNoteId,
  };
}

function mergeNoteStores(existingStore: NoteStore, incomingStore: NoteStore): NoteStore {
  const mergedNotes = new Map(existingStore.notes.map((note) => [note.id, note]));

  for (const incomingNote of incomingStore.notes) {
    const existingNote = mergedNotes.get(incomingNote.id);

    if (
      existingNote &&
      (existingNote.deletedAt !== null && incomingNote.deletedAt === null ||
        existingNote.deletedAt === incomingNote.deletedAt &&
          existingNote.updatedAt > incomingNote.updatedAt)
    ) {
      continue;
    }

    mergedNotes.set(incomingNote.id, incomingNote);
  }

  return normalizeNoteStore({
    schemaVersion: NOTE_STORE_SCHEMA_VERSION,
    notes: [...mergedNotes.values()],
    selectedNoteId: incomingStore.selectedNoteId ?? existingStore.selectedNoteId,
  });
}

export type StorageSettings = {
  storageDir: string | null;
  effectiveDir: string;
};

// Browser-only development stores notes in localStorage, so there is no folder to show.
export async function loadStorageSettings(): Promise<StorageSettings | null> {
  if (!isTauriRuntime()) return null;

  return invoke<StorageSettings>("get_storage_settings");
}

export async function changeStorageDir(dir: string): Promise<StorageSettings> {
  const settings = await invoke<StorageSettings>("set_storage_dir", { dir });
  await emit(NOTE_STORE_CHANGED_EVENT);

  return settings;
}

export async function loadNoteStore(): Promise<NoteStore> {
  if (isTauriRuntime()) {
    return normalizeNoteStore(await invoke<NoteStore>("load_note_store"));
  }

  const storedValue = window.localStorage.getItem(BROWSER_STORE_KEY);

  if (!storedValue) return emptyNoteStore;

  return normalizeNoteStore(JSON.parse(storedValue));
}

export async function saveNoteStore(store: NoteStore): Promise<void> {
  const storeToSave = normalizeNoteStore(store);

  if (isTauriRuntime()) {
    await invoke("save_note_store", { store: storeToSave });
    await emit(NOTE_STORE_CHANGED_EVENT);
    return;
  }

  const existingValue = window.localStorage.getItem(BROWSER_STORE_KEY);
  const existingStore = existingValue
    ? normalizeNoteStore(JSON.parse(existingValue))
    : emptyNoteStore;
  const mergedStore = mergeNoteStores(existingStore, storeToSave);
  window.localStorage.setItem(BROWSER_STORE_KEY, JSON.stringify(mergedStore));
  window.dispatchEvent(new CustomEvent(NOTE_STORE_CHANGED_EVENT));
}

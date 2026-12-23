import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyNoteStore, type AccountNoteStore, type Note, type NoteStore } from "../storage";
import type { Database, NoteRow } from "./database.types";
import { mergeAccountNotes, noteFields, type LocalNoteLink, type RemoteNotes } from "./noteSync";

type AccountCache = NoteStore & { links?: Record<string, LocalNoteLink> };

export function createAccountNotes(projectUrl: string, userId: string) {
  const key = `memo-app:account-notes:${projectUrl}:${userId}`;
  const listeners = new Set<() => void>();
  const edits = new Set<() => void>();
  const read = (): AccountCache => {
    const raw = localStorage.getItem(key);
    return raw === null ? emptyNoteStore : JSON.parse(raw);
  };
  const merge = (notes: Note[], selectedId?: string | null, link?: { remote: string; local: LocalNoteLink }) =>
    navigator.locks.request(key, () => {
      const current = read();
      const merged = mergeAccountNotes(current.notes, notes);
      const selected = selectedId === undefined ? current.selectedNoteId : selectedId;
      const next = {
        ...current,
        notes: merged,
        ...(link ? { links: { ...current.links, [link.remote]: link.local } } : {}),
        selectedNoteId: merged.some((note) => note.id === selected && note.deletedAt === null)
          ? selected : null,
      };
      if (JSON.stringify(next) === JSON.stringify(current)) return false;
      localStorage.setItem(key, JSON.stringify(next));
      listeners.forEach((listener) => listener());
      return true;
    });
  const subscribe = (listener: () => void) => {
    const acrossWindows = (event: StorageEvent) => {
      if (event.key === key) listener();
    };
    listeners.add(listener);
    window.addEventListener("storage", acrossWindows);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", acrossWindows);
    };
  };
  const store: AccountNoteStore = {
    load: async () => read(),
    save: async (incoming) => {
      if (await merge(incoming.notes, incoming.selectedNoteId)) {
        edits.forEach((listener) => listener());
      }
    },
    subscribe,
  };
  return {
    read: () => read().notes,
    snapshot: read,
    merge,
    store,
    onEdit: (listener: () => void) => {
      edits.add(listener);
      return () => { edits.delete(listener); };
    },
  };
}

export function remoteAccountNotes(
  client: SupabaseClient<Database>,
  userId: string,
  signal: AbortSignal,
): RemoteNotes & { get: (id: string) => Promise<NoteRow | null> } {
  return {
    async list() {
      const rows: NoteRow[] = [];
      let cursor: string | undefined;
      for (;;) {
        const query = client.from("notes").select("*")
          .eq("user_id", userId).order("id", { ascending: true }).limit(200);
        if (cursor !== undefined) query.gt("id", cursor);
        const { data, error } = await query.abortSignal(signal);
        if (error) throw error;
        if (data.length === 0) return rows;
        rows.push(...data);
        cursor = data[data.length - 1].id;
      }
    },
    async get(id) {
      const { data, error } = await client.from("notes").select("*")
        .eq("user_id", userId).eq("id", id).abortSignal(signal).maybeSingle();
      if (error) throw error;
      return data;
    },
    async insert(note) {
      const { error } = await client.from("notes").insert({
        ...noteFields(note),
        user_id: userId,
        id: note.id,
        created_at: note.createdAt,
      }).abortSignal(signal);
      if (error?.code === "23505") return false;
      if (error) throw error;
      return true;
    },
    async update(note, previous) {
      const fields = noteFields(note);
      if (Date.parse(fields.updated_at) === Date.parse(previous.updated_at)) {
        fields.updated_at = new Date(Date.parse(fields.updated_at) + 1).toISOString();
      }
      const query = client.from("notes").update(fields)
        .eq("user_id", userId).eq("id", note.id).eq("updated_at", previous.updated_at);
      if (previous.deleted_at === null) query.is("deleted_at", null);
      else query.eq("deleted_at", previous.deleted_at);
      const { data, error } = await query.select("id").abortSignal(signal);
      if (error) throw error;
      return data.length === 1;
    },
  };
}

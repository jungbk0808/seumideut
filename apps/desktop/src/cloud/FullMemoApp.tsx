import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import App from "../App";
import { loadNoteStore, saveNoteStore, type AccountNoteStore, type Note } from "../storage";
import { createAccountNotes, remoteAccountNotes } from "./accountNotes";
import { getAuthController } from "./auth";
import { getSupabaseClient } from "./client";
import { readSupabaseConfig } from "./config";
import {
  cloudDisplayId, cloudNoteId, cloudSyncState, desktopNoteStore, fromRow, mergeAccountNotes,
  noteFingerprint, planLocalCopies, sameNoteContent, stopCloudSync, syncNotes, type CloudState,
} from "./noteSync";
import { NoteStorageIcon, NoteSyncControls } from "./NoteSyncControls";

const POLL_MS = 15_000;
const REQUEST_TIMEOUT_MS = 20_000;

function subscribeConnectivity(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

const isOnline = () => navigator.onLine;

function AccountWorkspace({ userId }: { userId: string }) {
  const project = readSupabaseConfig(import.meta.env)!;
  const account = useMemo(() => createAccountNotes(project.url, userId), [project.url, userId]);
  const [confirmed, setConfirmed] = useState(new Map<string, Note>());
  const [failures, setFailures] = useState(new Map<string, Note>());
  const online = useSyncExternalStore(subscribeConnectivity, isOnline);
  const retry = useRef<() => void>(() => {});
  const lifetimeRef = useRef<AbortController>();
  const auth = getAuthController();

  const store = useMemo<AccountNoteStore>(() => ({
    load: async () => desktopNoteStore(await loadNoteStore(), account.snapshot()),
    async save(incoming) {
      const cloud: Note[] = [];
      const local: Note[] = [];
      for (const note of incoming.notes) {
        const remoteId = cloudNoteId(note.id);
        if (remoteId) cloud.push({ ...note, id: remoteId });
        else local.push(note);
      }
      const selectedCloud = incoming.selectedNoteId ? cloudNoteId(incoming.selectedNoteId) : null;
      if (local.length) await saveNoteStore({ ...incoming, notes: local, selectedNoteId: selectedCloud ? null : incoming.selectedNoteId });
      if (cloud.length) await account.store.save({ ...incoming, notes: cloud, selectedNoteId: selectedCloud });
    },
    subscribe: account.store.subscribe,
  }), [account]);

  useEffect(() => {
    const lifetime = new AbortController();
    lifetimeRef.current = lifetime;
    let running = false;
    let queued = false;
    let timer: number | undefined;
    const run = async () => {
      if (lifetime.signal.aborted || auth.getSnapshot().user?.id !== userId || !isOnline()) return;
      if (running) {
        queued = true;
        return;
      }
      running = true;
      const ack = new Map<string, Note>();
      let attempted: Note[] = [];
      let failed = false;
      try {
        attempted = account.read();
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
        const remote = remoteAccountNotes(getSupabaseClient()!, userId, signal);
        await syncNotes(remote, account, signal, (note) => ack.set(note.id, note));
      } catch {
        failed = isOnline();
      } finally {
        if (ack.size && !lifetime.signal.aborted) {
          setConfirmed((previous) => new Map([...previous, ...ack]));
        }
        if (!lifetime.signal.aborted) {
          setFailures((previous) => {
            const next = new Map(previous);
            if (failed) {
              for (const note of attempted) next.set(note.id, note);
            }
            for (const id of ack.keys()) next.delete(id);
            return next;
          });
        }
        running = false;
        if (queued && !lifetime.signal.aborted) {
          queued = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void run(); }, 500);
    };
    retry.current = schedule;
    const unsubscribe = account.onEdit(schedule);
    window.addEventListener("online", schedule);
    window.addEventListener("focus", schedule);
    const interval = window.setInterval(schedule, POLL_MS);
    schedule();
    return () => {
      lifetime.abort();
      unsubscribe();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener("online", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [account, auth, userId]);

  const stateFor = (note: Note): CloudState => {
    const id = cloudNoteId(note.id);
    if (!id) return "local";
    return cloudSyncState(note, confirmed.get(id), failures.get(id), online);
  };
  const requestSignal = () => {
    const lifetime = lifetimeRef.current;
    if (!lifetime || lifetime.signal.aborted || auth.getSnapshot().user?.id !== userId) {
      throw new Error("Account unavailable");
    }
    return AbortSignal.any([lifetime.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  };
  const start = async (localId: string) => {
    const signal = requestSignal();
    const local = await loadNoteStore();
    const note = local.notes.find((entry) => entry.id === localId && entry.deletedAt === null);
    if (!note) throw new Error("Local note unavailable");
    signal.throwIfAborted();
    // Serialize enable requests from different windows. A fresh upload ID keeps
    // earlier cloud tombstones effective if the user enables sync again.
    return navigator.locks.request(`memo-enable:${userId}:${localId}`, async () => {
      signal.throwIfAborted();
      const snapshot = account.snapshot();
      const linked = snapshot.notes.find((entry) => entry.deletedAt === null && snapshot.links?.[entry.id]?.id === localId);
      if (linked) return cloudDisplayId(linked.id);
      const id = crypto.randomUUID();
      const fingerprint = await noteFingerprint(note);
      signal.throwIfAborted();
      await account.merge([{ ...note, id }], id, { remote: id, local: { id: localId, fingerprint } });
      retry.current();
      return cloudDisplayId(id);
    });
  };
  const stop = async (id: string) => {
    const signal = requestSignal();
    const remoteId = cloudNoteId(id);
    const snapshot = account.snapshot();
    const cached = snapshot.notes.find((note) => note.id === remoteId && note.deletedAt === null);
    if (!cached) throw new Error("Cloud note unavailable");
    const remote = remoteAccountNotes(getSupabaseClient()!, userId, signal);
    return stopCloudSync(cached, remote, async (copy) => {
      const local = await loadNoteStore();
      const link = snapshot.links?.[cached.id];
      const originalId = link?.id ?? cached.id;
      const original = local.notes.find((note) => note.id === originalId && note.deletedAt === null);
      if (original && sameNoteContent(copy, original)) return original.id;
      signal.throwIfAborted();
      // Update the original only when it still matches the version linked on
      // this PC. Keep independent local edits as a separate note.
      if (link && original && await noteFingerprint(original) === link.fingerprint) {
        copy = { ...copy, id: original.id };
      }
      signal.throwIfAborted();
      const previous = local.notes.find((note) => note.id === copy.id);
      if (previous?.deletedAt) copy = { ...copy, id: crypto.randomUUID() };
      await saveNoteStore({ ...local, notes: [copy], selectedNoteId: copy.id });
      return copy.id;
    }, (tombstone) => account.merge([tombstone]), signal);
  };
  const keepAccountNotesLocally = async (ownerId: string) => {
    if (ownerId !== userId) throw new Error("Account changed");
    const signal = requestSignal();
    const remote = remoteAccountNotes(getSupabaseClient()!, userId, signal);
    const notes = mergeAccountNotes(account.read(), (await remote.list()).map(fromRow));
    const local = await loadNoteStore();
    const copies = await planLocalCopies(notes, local.notes, [project.url, ownerId]);
    signal.throwIfAborted();
    if (copies.length) await saveNoteStore({ ...local, notes: copies });
  };

  return (
    <App accountStore={store} cloudDefaults onKeepAccountNotesLocally={keepAccountNotesLocally}
      storageIcon={(note) => <NoteStorageIcon state={stateFor(note) === "offline" || stateFor(note) === "failed" ? "pending" : stateFor(note)} />}
      noteStorage={(note, flush, select) => (
        <NoteSyncControls key={note.id} state={stateFor(note)}
          onRetry={() => {
            const id = cloudNoteId(note.id);
            if (id) setFailures((previous) => {
              const next = new Map(previous);
              next.delete(id);
              return next;
            });
            retry.current();
          }}
          onStart={async () => {
            if (!(await flush())) throw new Error("Unsaved note");
            await select(await start(note.id));
          }}
          onStop={async () => {
            if (!(await flush())) throw new Error("Unsaved note");
            await select(await stop(note.id));
          }}
        />
      )}
    />
  );
}

export default function FullMemoApp() {
  const auth = getAuthController();
  const { user } = useSyncExternalStore(auth.subscribe, auth.getSnapshot);
  const [restored, setRestored] = useState(false);
  const [localPending, setLocalPending] = useState(false);
  useEffect(() => {
    let active = true;
    void auth.initialize().finally(() => { if (active) setRestored(true); });
    return () => { active = false; };
  }, [auth]);

  if (restored && user && !localPending) return <AccountWorkspace key={user.id} userId={user.id} />;
  return <App onPendingEdit={setLocalPending} storageIcon={() => <NoteStorageIcon state="local" />}
    noteStorage={() => <NoteSyncControls state="local" />} />;
}

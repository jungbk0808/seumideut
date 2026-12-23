import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import App from "../App";
import { loadNoteStore, saveNoteStore, type Note } from "../storage";
import { createAccountNotes, remoteAccountNotes } from "./accountNotes";
import { getAuthController } from "./auth";
import { getSupabaseClient } from "./client";
import { readSupabaseConfig } from "./config";
import { findImportableNotes, fromRow, mergeAccountNotes, planLocalCopies, syncNotes } from "./noteSync";
import type { AuthUser } from "./authController";
import { ImportNotesDialog } from "./ImportNotesDialog";

const SYNC_INTERVAL_MS = 15_000;
const SYNC_EDIT_DELAY_MS = 500;
const SYNC_REQUEST_TIMEOUT_MS = 20_000;
type SyncStatus = "syncing" | "synced" | "failed";
const syncMessages: Record<SyncStatus, string> = {
  syncing: "계정 메모 동기화 중…",
  synced: "계정 메모 동기화됨",
  failed: "동기화 대기 중 · 연결되면 다시 시도해요",
};

function AccountWorkspace({ user, onLeave }: { user: AuthUser; onLeave: () => void }) {
  const userId = user.id;
  const project = readSupabaseConfig(import.meta.env)!;
  const account = useMemo(() => createAccountNotes(project.url, userId), [project.url, userId]);
  const [status, setStatus] = useState<SyncStatus>("syncing");
  const [importMessage, setImportMessage] = useState("");
  const [isImporting, setIsImporting] = useState(false);
  const [importCandidates, setImportCandidates] = useState<Note[] | null>(null);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const retry = useRef<() => void>(() => {});
  const lifetimeRef = useRef<AbortController>();

  useEffect(() => {
    const lifetime = new AbortController();
    lifetimeRef.current = lifetime;
    let running = false;
    let queued = false;
    let timer: number | undefined;

    const run = async () => {
      if (running) {
        queued = true;
        return;
      }
      running = true;
      setStatus("syncing");
      const request = new AbortController();
      const abortRequest = () => request.abort();
      lifetime.signal.addEventListener("abort", abortRequest, { once: true });
      const timeout = window.setTimeout(abortRequest, SYNC_REQUEST_TIMEOUT_MS);
      let settled = false;
      try {
        const remote = remoteAccountNotes(getSupabaseClient()!, userId, request.signal);
        settled = await syncNotes(remote, account, request.signal);
        if (!lifetime.signal.aborted) setStatus(settled ? "synced" : "failed");
      } catch {
        if (!lifetime.signal.aborted) setStatus("failed");
      } finally {
        window.clearTimeout(timeout);
        lifetime.signal.removeEventListener("abort", abortRequest);
        running = false;
        if (queued && !lifetime.signal.aborted) {
          queued = false;
          schedule();
        }
      }
    };
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void run(); }, SYNC_EDIT_DELAY_MS);
    };
    const unsubscribe = account.onEdit(schedule);
    retry.current = schedule;
    window.addEventListener("online", schedule);
    window.addEventListener("focus", schedule);
    const interval = window.setInterval(schedule, SYNC_INTERVAL_MS);
    schedule();
    return () => {
      lifetime.abort();
      unsubscribe();
      window.clearTimeout(timer);
      window.clearInterval(interval);
      window.removeEventListener("online", schedule);
      window.removeEventListener("focus", schedule);
    };
  }, [account, userId]);

  const openImport = async () => {
    const lifetime = lifetimeRef.current;
    if (!lifetime || loadingCandidates) return;
    setLoadingCandidates(true);
    setImportMessage("");
    try {
      const local = await loadNoteStore();
      if (lifetime.signal.aborted) return;
      const notes = findImportableNotes(local.notes, account.read())
        .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      if (notes.length) setImportCandidates(notes);
      else setImportMessage("새로 가져올 로컬 메모가 없어요.");
    } catch {
      if (!lifetime.signal.aborted) setImportMessage("로컬 메모를 불러오지 못했어요.");
    } finally {
      if (!lifetime.signal.aborted) setLoadingCandidates(false);
    }
  };

  const importLocal = async (selectedIds: Set<string>) => {
    const lifetime = lifetimeRef.current;
    if (!lifetime || lifetime.signal.aborted || isImporting || selectedIds.size === 0) return;
    setImportCandidates(null);
    setIsImporting(true);
    setImportMessage("");
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS)]);
    let imported = 0;
    try {
      const local = await loadNoteStore();
      signal.throwIfAborted();
      const notes = findImportableNotes(local.notes.filter((note) => selectedIds.has(note.id)), account.read());
      const remote = remoteAccountNotes(getSupabaseClient()!, userId, signal);
      for (const note of notes) {
        signal.throwIfAborted();
        if (await remote.insert(note)) {
          signal.throwIfAborted();
          imported++;
          await account.merge([note]);
        }
      }
      setImportMessage(imported ? `로컬 메모 ${imported}개를 계정 메모에 복사했어요.` : "새로 가져올 로컬 메모가 없어요.");
    } catch {
      if (!lifetime.signal.aborted) {
        setImportMessage(imported
          ? `${imported}개를 복사했어요. 나머지를 가져오려면 다시 시도해 주세요.`
          : "로컬 메모를 가져오지 못했어요. 다시 시도해 주세요.");
      }
    } finally {
      if (!lifetime.signal.aborted) {
        setIsImporting(false);
        retry.current();
      }
    }
  };

  return (
    <App
      accountStore={account.store}
      onLeaveAccount={onLeave}
      accountActions={
        <div className="settings-section account-sync">
          {user.email && <span className="account-identity">{user.email}</span>}
          <p className="settings-help" role="status">{syncMessages[status]}</p>
          {status === "failed" && (
            <button className="text-button" type="button" onClick={() => retry.current()}>다시 시도</button>
          )}
          <button className="text-button" type="button" onClick={() => { void openImport(); }}
            disabled={status !== "synced" || loadingCandidates || isImporting}>
            {isImporting ? "가져오는 중…" : "로컬 메모 가져오기"}
          </button>
          {importCandidates && (
            <ImportNotesDialog notes={importCandidates} onCancel={() => setImportCandidates(null)}
              onConfirm={(ids) => { void importLocal(ids); }} />
          )}
          {importMessage && <p className="settings-help" role="status">{importMessage}</p>}
        </div>
      }
    />
  );
}

export default function FullMemoApp() {
  const auth = getAuthController();
  const { user, phase } = useSyncExternalStore(auth.subscribe, auth.getSnapshot);
  const [openedAccount, setOpenedAccount] = useState<string | null>(null);
  useEffect(() => { void auth.initialize(); }, [auth]);
  useEffect(() => {
    if (openedAccount && user?.id !== openedAccount) setOpenedAccount(null);
  }, [openedAccount, user?.id]);

  if (openedAccount && user?.id === openedAccount) {
    return <AccountWorkspace key={user.id} user={user} onLeave={() => setOpenedAccount(null)} />;
  }

  const keepAccountNotesLocally = async (ownerId: string) => {
    const project = readSupabaseConfig(import.meta.env)!;
    const account = createAccountNotes(project.url, ownerId);
    const remote = remoteAccountNotes(getSupabaseClient()!, ownerId, AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS));
    const rows = await remote.list();
    const notes = mergeAccountNotes(account.read(), rows.map(fromRow));
    const local = await loadNoteStore();
    const copies = await planLocalCopies(notes, local.notes, [project.url, ownerId]);
    if (auth.getSnapshot().user?.id !== ownerId) throw new Error("Account changed");
    if (copies.length) await saveNoteStore({ ...local, notes: copies });
  };

  return <App onOpenAccount={user && phase === "ready" ? () => setOpenedAccount(user.id) : undefined}
    onKeepAccountNotesLocally={keepAccountNotesLocally} />;
}

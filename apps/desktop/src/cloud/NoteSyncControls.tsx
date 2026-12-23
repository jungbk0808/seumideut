import { Cloud, CloudUpload, RefreshCw, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { NoteTransferDialog } from "../NoteTransferDialog";
import type { CloudState } from "./noteSync";

const labels: Record<CloudState, string> = {
  local: "이 PC에만 저장",
  pending: "클라우드 동기화 대기 중",
  offline: "오프라인으로 동기화 대기 중",
  failed: "동기화 실패",
  synced: "클라우드 동기화됨",
};

export function NoteStorageIcon({ state, decorative = false, neutral = false }: {
  state: CloudState;
  decorative?: boolean;
  neutral?: boolean;
}) {
  const glyph = neutral && (state === "offline" || state === "failed") ? "pending" : state;
  return (
    <span className={`note-storage-icon note-storage-${glyph}`}
      title={decorative ? undefined : labels[state]}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : labels[state]} aria-hidden={decorative || undefined}>
      {glyph === "local" && (
        <Cloud size={16} aria-hidden="true"><path d="M3 3l18 18" /></Cloud>
      )}
      {(glyph === "pending" || glyph === "offline") && <RefreshCw size={14} aria-hidden="true" />}
      {glyph === "failed" && <Cloud size={16} aria-hidden="true"><path d="m9 11 5 5m0-5-5 5" /></Cloud>}
      {glyph === "synced" && (
        <Cloud size={16} aria-hidden="true"><path d="m8.5 13 2.5 2.5 4.5-4.5" /></Cloud>
      )}
    </span>
  );
}

export function NoteSyncControls({ state, onStart, onStop, onRetry }: {
  state: CloudState;
  onStart?: () => Promise<void>;
  onStop?: () => Promise<void>;
  onRetry?: () => void;
}) {
  const [confirmStop, setConfirmStop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const execute = async (action: () => Promise<void>, failure: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await action();
      setConfirmStop(false);
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="note-sync-strip">
      <div className={`note-sync-badge note-storage-${state}`} role="status" title={labels[state]}>
        <NoteStorageIcon state={state} decorative />
        <span>{labels[state]}</span>
      </div>
      {state === "failed" && onRetry && (
        <button type="button" className="text-button note-sync-button note-sync-retry"
          disabled={busy} onClick={onRetry}>
          다시 시도
        </button>
      )}
      {state === "local" && onStart && (
        <button type="button" className="text-button note-sync-button" disabled={busy}
          onClick={() => { void execute(onStart, "동기화를 시작하지 못했어요. 다시 시도해 주세요."); }}>
          <CloudUpload size={16} aria-hidden="true" /> 클라우드로 동기화
        </button>
      )}
      {state !== "local" && onStop && (
        <button type="button" className="text-button note-sync-button" disabled={busy}
          onClick={() => { setError(null); setConfirmStop(true); }}>
          동기화 중지
        </button>
      )}
      {!confirmStop && error && <p className="settings-error" role="alert">{error}</p>}
      {confirmStop && onStop && (
        <NoteTransferDialog title="클라우드 동기화를 중지할까요?"
          action={busy ? "삭제 중…" : "클라우드에서 삭제"} destructive busy={busy}
          onCancel={() => { setConfirmStop(false); setError(null); }}
          onConfirm={() => { void execute(onStop, "클라우드에서 삭제하지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요."); }}>
          <p className="note-sync-warning"><TriangleAlert size={17} aria-hidden="true" />
            <span>이 메모는 클라우드와 같은 계정의 다른 기기에서 삭제돼요.<br />이 PC의 메모는 남아요.</span>
          </p>
          {error && <p className="settings-error" role="alert">{error}</p>}
        </NoteTransferDialog>
      )}
    </div>
  );
}

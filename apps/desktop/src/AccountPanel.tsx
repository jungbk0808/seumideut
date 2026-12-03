import { useEffect, useState, useSyncExternalStore } from "react";
import { getAuthController } from "./cloud/auth";
import { NoteTransferDialog } from "./NoteTransferDialog";

export function AccountPanel({ onOpenAccount, onKeepAccountNotesLocally }: {
  onOpenAccount?: () => void;
  onKeepAccountNotesLocally?: (userId: string) => Promise<void>;
}) {
  const controller = getAuthController();
  const { phase, user, error } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [keepLocal, setKeepLocal] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  useEffect(() => { void controller.initialize(); }, [controller]);
  const busy = phase !== "ready" && phase !== "unconfigured";
  const buttonText = phase === "opening" ? "브라우저 여는 중..."
    : phase === "waiting" ? "로그인 기다리는 중..."
    : phase === "exchanging" ? "로그인 확인 중..."
    : phase === "signing-out" ? "로그아웃 중..."
    : phase === "loading" ? "로그인 확인 중..."
    : user ? "로그아웃" : "Google로 로그인";

  const signOut = async () => {
    if (!user || isLoggingOut) return;
    setIsLoggingOut(true);
    setLogoutError(null);
    try {
      if (keepLocal) await onKeepAccountNotesLocally?.(user.id);
    } catch {
      setLogoutError("계정 메모를 로컬에 저장하지 못했어요. 연결과 저장 폴더를 확인해 주세요.");
      setIsLoggingOut(false);
      return;
    }
    if (controller.getSnapshot().user?.id === user.id) await controller.signOut();
    setConfirmLogout(false);
    setIsLoggingOut(false);
  };

  return (
    <div className="settings-section" aria-label="계정">
      <span className="settings-section-label">계정</span>
      <div className="settings-card">
        <div className="settings-row">
          <span className="account-identity" aria-live="polite">
            {user ? user.email ?? "Google 계정으로 로그인됨" : "로그인하지 않음"}
          </span>
          <button className="text-button" type="button" disabled={busy || phase === "unconfigured"}
            onClick={() => {
              if (!user) {
                void controller.signIn();
                return;
              }
              setKeepLocal(false);
              setLogoutError(null);
              setConfirmLogout(true);
            }}>
            {buttonText}
          </button>
        </div>
        {phase === "waiting" && (
          <div className="settings-row">
            <p className="settings-help" role="status">브라우저에서 Google 로그인을 완료해 주세요.</p>
            <button className="text-button" type="button" onClick={() => { void controller.cancel(); }}>취소</button>
          </div>
        )}
        <p className="settings-help">
          {phase === "unconfigured" ? "로그인 연결 정보가 아직 설정되지 않았어요. 로컬 메모는 계속 사용할 수 있어요."
            : "계정 메모에서 작성한 메모는 같은 Google 계정으로 동기화됩니다."}
        </p>
        {user && onOpenAccount && (
          <button className="text-button" type="button" disabled={busy} onClick={onOpenAccount}>
            계정 메모 열기
          </button>
        )}
        {error && <p className="settings-error" role="alert">{error}</p>}
      </div>
      {confirmLogout && user && (
        <NoteTransferDialog title="로그아웃" action={isLoggingOut ? "처리 중…" : "로그아웃"}
          busy={isLoggingOut} onCancel={() => setConfirmLogout(false)} onConfirm={() => { void signOut(); }}>
          {onKeepAccountNotesLocally && (
            <>
              <label className="note-transfer-option">
                <input type="checkbox" checked={keepLocal} disabled={isLoggingOut}
                  onChange={(event) => setKeepLocal(event.target.checked)} />
                <span>계정 메모를 이 PC에 남기기</span>
              </label>
              <p>선택하면 로그아웃 후에도 로컬 메모 목록에서 볼 수 있어요.</p>
            </>
          )}
          {logoutError && <p className="settings-error" role="alert">{logoutError}</p>}
        </NoteTransferDialog>
      )}
    </div>
  );
}

import { useEffect, useRef, type ReactNode } from "react";

export function NoteTransferDialog({
  title,
  children,
  action,
  disabled = false,
  busy = false,
  destructive = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  action: string;
  disabled?: boolean;
  busy?: boolean;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="note-transfer-dialog"
      aria-labelledby="note-transfer-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <h2 id="note-transfer-title">{title}</h2>
      {children}
      <div className="delete-modal-actions">
        <button className="text-button" type="button" disabled={busy} onClick={onCancel}>취소</button>
        <button className={destructive ? "danger-button note-transfer-danger" : "text-button note-transfer-confirm"} type="button"
          disabled={busy || disabled} onClick={onConfirm}>
          {action}
        </button>
      </div>
    </dialog>
  );
}

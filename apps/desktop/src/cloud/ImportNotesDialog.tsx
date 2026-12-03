import { useState } from "react";
import { NoteTransferDialog } from "../NoteTransferDialog";
import type { Note } from "../storage";

export function ImportNotesDialog({ notes, onCancel, onConfirm }: {
  notes: Note[];
  onCancel: () => void;
  onConfirm: (ids: Set<string>) => void;
}) {
  const [selected, setSelected] = useState(new Set<string>());
  const allSelected = selected.size === notes.length;

  return (
    <NoteTransferDialog
      title="로컬 메모 가져오기"
      action={selected.size ? `${selected.size}개 가져오기` : "가져오기"}
      disabled={selected.size === 0}
      onCancel={onCancel}
      onConfirm={() => onConfirm(selected)}
    >
      <p>선택한 메모를 계정에 복사합니다. 이 PC의 원본은 그대로 남아요.</p>
      <label className="note-transfer-option note-transfer-all">
        <input
          type="checkbox"
          checked={allSelected}
          ref={(input) => { if (input) input.indeterminate = selected.size > 0 && !allSelected; }}
          onChange={(event) => setSelected(new Set(event.target.checked ? notes.map((note) => note.id) : []))}
        />
        <span>전체 선택 · {notes.length}개</span>
      </label>
      <ul className="note-transfer-list" aria-label="가져올 수 있는 메모">
        {notes.map((note) => (
          <li key={note.id}>
            <label className="note-transfer-option">
              <input type="checkbox" checked={selected.has(note.id)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((current) => {
                    const next = new Set(current);
                    if (checked) next.add(note.id);
                    else next.delete(note.id);
                    return next;
                  });
                }}
              />
              <span>
                <strong>{note.title.trim() || "제목 없음"}</strong>
                {note.content.trim() && <small>{note.content.trim().slice(0, 100)}</small>}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </NoteTransferDialog>
  );
}

import { emitTo, listen } from "@tauri-apps/api/event";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  Check,
  CodeXml,
  Copy,
  Minus,
  Newspaper,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type Note,
  type NoteStore,
  type AccountNoteStore,
  NOTE_STORE_CHANGED_EVENT,
  NOTE_SCHEMA_VERSION,
  type StorageSettings,
  changeStorageDir,
  emptyNoteStore,
  loadNoteStore,
  loadStorageSettings,
  saveNoteStore,
} from "./storage";
import { MarkdownRichEditor } from "./MarkdownRichEditor";
import {
  countCharacters,
  filterNotes,
  getEmptyListMessage,
} from "./notePresentation";
import { SettingsPanel } from "./SettingsPanel";
import {
  WIDGET_IDENTITY_REQUEST_EVENT,
  WIDGET_IDENTITY_RESPONSE_EVENT,
  WIDGET_WINDOW_SIZE,
  type WidgetIdentityRequest,
  type WidgetIdentityResponse,
  openFullMemoWindow,
  openNewWidgetMemoWindow,
  openWidgetMemoWindow,
} from "./windows";

const brandLogo = "/logo.svg";
const WIDGET_RESIZE_DIRECTIONS = [
  "North", "South", "East", "West",
  "NorthEast", "NorthWest", "SouthEast", "SouthWest",
] as const;

type ViewMode = "full" | "widget";
type MarkdownViewMode = "preview" | "source";
type FullPanel = "editor" | "settings";
type SaveStatus = "loading" | "idle" | "saving" | "saved" | "failed";
type LaunchContext = {
  viewMode: ViewMode;
  requestedNoteId: string | null;
  forceNewNote: boolean;
  keepInitialPosition: boolean;
};

const WINDOW_SIZES: Record<ViewMode, { width: number; height: number; minWidth: number; minHeight: number }> = {
  full: { width: 1080, height: 720, minWidth: 760, minHeight: 520 },
  widget: WIDGET_WINDOW_SIZE,
};

function createEmptyNote(cloud = false): Note {
  const now = new Date().toISOString();

  return {
    id: `${cloud ? "cloud:" : ""}${crypto.randomUUID()}`,
    title: "",
    content: "",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    isPinned: false,
    schemaVersion: NOTE_SCHEMA_VERSION,
  };
}

function getLaunchContext(): LaunchContext {
  const params = new URLSearchParams(window.location.search);

  return {
    viewMode: params.get("view") === "full" ? "full" : "widget",
    requestedNoteId: params.get("noteId"),
    forceNewNote: params.get("new") === "1",
    keepInitialPosition: params.get("positioned") === "1",
  };
}

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function isPersistableNote(note: Note) {
  return Boolean(note.title.trim() || note.content.trim());
}

function sortByUpdatedAt(notes: Note[]) {
  return [...notes].sort(
    (firstNote, secondNote) =>
      new Date(secondNote.updatedAt).getTime() -
      new Date(firstNote.updatedAt).getTime(),
  );
}

function formatRelativeTime(isoDate: string) {
  const updatedTime = new Date(isoDate).getTime();
  const diffInMs = Date.now() - updatedTime;

  if (!Number.isFinite(updatedTime) || diffInMs < 60_000) return "방금 전";

  const diffInMinutes = Math.floor(diffInMs / 60_000);
  if (diffInMinutes < 60) return `${diffInMinutes}분 전`;

  const diffInHours = Math.floor(diffInMinutes / 60);
  if (diffInHours < 24) return `${diffInHours}시간 전`;

  const diffInDays = Math.floor(diffInHours / 24);
  if (diffInDays === 1) return "어제";

  return `${diffInDays}일 전`;
}

function getNoteTitle(note: Note) {
  return note.title.trim() || "제목 없음";
}

function getPreview(note: Note) {
  return note.content.trim().split(/\s*\n+\s*/)[0] || "새 메모";
}

function getSaveStatusText(saveStatus: SaveStatus) {
  if (saveStatus === "loading") return "불러오는 중...";
  if (saveStatus === "saving") return "저장 중...";
  if (saveStatus === "saved") return "저장됨";
  if (saveStatus === "failed") return "저장 실패 · 재시도";

  return "저장 전";
}

function MarkdownViewToggle({
  mode,
  onModeChange,
}: {
  mode: MarkdownViewMode;
  onModeChange: (mode: MarkdownViewMode) => void;
}) {
  return (
    <div className="view-toggle" aria-label="마크다운 보기 방식">
      <button
        className={mode === "preview" ? "selected" : ""}
        type="button"
        aria-label="미리보기"
        title="미리보기"
        onClick={() => onModeChange("preview")}
      >
        <Newspaper size={16} aria-hidden="true" />
      </button>
      <button
        className={mode === "source" ? "selected" : ""}
        type="button"
        aria-label="코드 보기"
        title="코드 보기"
        onClick={() => onModeChange("source")}
      >
        <CodeXml size={16} aria-hidden="true" />
      </button>
    </div>
  );
}

function toPersistableStore(notes: Note[], selectedNoteId: string): NoteStore {
  const persistableNotes = sortByUpdatedAt(
    notes.filter(
      (note) =>
        note.deletedAt !== null ||
        isPersistableNote(note) ||
        note.id === selectedNoteId,
    ),
  );
  const activePersistableNotes = persistableNotes.filter(
    (note) => note.deletedAt === null,
  );
  const persistableSelectedNoteId = activePersistableNotes.some(
    (note) => note.id === selectedNoteId,
  )
    ? selectedNoteId
    : (activePersistableNotes[0]?.id ?? null);

  return {
    ...emptyNoteStore,
    notes: persistableNotes,
    selectedNoteId: persistableSelectedNoteId,
  };
}

function DeleteConfirmationModal({
  isDeleting,
  error,
  onCancel,
  onConfirm,
}: {
  isDeleting: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    cancelButtonRef.current?.focus();
  }, []);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && !isDeleting) {
      event.preventDefault();
      onCancel();
    }

    if (event.key === "Tab") {
      const target = event.shiftKey
        ? cancelButtonRef.current
        : confirmButtonRef.current;
      if (document.activeElement === target) {
        event.preventDefault();
        (event.shiftKey
          ? confirmButtonRef.current
          : cancelButtonRef.current
        )?.focus();
      }
    }
  };

  return (
    <div
      className="delete-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isDeleting) onCancel();
      }}
    >
      <div
        className="delete-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delete-modal-title"
        aria-describedby="delete-modal-description"
        onKeyDown={handleKeyDown}
      >
        <h2 id="delete-modal-title">메모를 삭제할까요?</h2>
        <p id="delete-modal-description">
          삭제하면 목록에서 사라져요.
          <br />
          MVP에서는 복구를 지원하지 않을 수 있어요.
        </p>
        {error && (
          <p className="delete-modal-error" role="alert">
            {error}
          </p>
        )}
        <div className="delete-modal-actions">
          <button
            ref={cancelButtonRef}
            className="text-button"
            type="button"
            disabled={isDeleting}
            onClick={onCancel}
          >
            취소
          </button>
          <button
            ref={confirmButtonRef}
            className="danger-button"
            type="button"
            disabled={isDeleting}
            onClick={onConfirm}
          >
            {isDeleting ? "삭제 중..." : "삭제"}
          </button>
        </div>
      </div>
    </div>
  );
}

type AppProps = {
  accountStore?: AccountNoteStore;
  cloudDefaults?: boolean;
  storageIcon?: (note: Note) => React.ReactNode;
  noteStorage?: (note: Note, flush: () => Promise<boolean>, select: (id: string) => Promise<void>) => React.ReactNode;
  onPendingEdit?: (pending: boolean) => void;
  onKeepAccountNotesLocally?: (userId: string) => Promise<void>;
};

export default function App({ accountStore, cloudDefaults = false, storageIcon, noteStorage, onPendingEdit, onKeepAccountNotesLocally }: AppProps) {
  const loadStore = accountStore?.load ?? loadNoteStore;
  const saveStore = accountStore?.save ?? saveNoteStore;
  const [launchContext] = useState(getLaunchContext);
  const viewMode = launchContext.viewMode;
  const [notes, setNotes] = useState<Note[]>([]);
  const [selectedNoteId, setSelectedNoteId] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [isWindowPinned, setIsWindowPinned] = useState(false);
  const [isWindowActive, setIsWindowActive] = useState(() => document.hasFocus());
  const [isFullWindowMaximized, setIsFullWindowMaximized] = useState(false);
  const [isPinReady, setIsPinReady] = useState(false);
  const [isPinUpdating, setIsPinUpdating] = useState(false);
  const [pinError, setPinError] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("loading");
  const [markdownViewMode, setMarkdownViewMode] =
    useState<MarkdownViewMode>("preview");
  const [hasLoadedStore, setHasLoadedStore] = useState(false);
  const [hasPendingSave, setHasPendingSave] = useState(false);
  const [saveAttempt, setSaveAttempt] = useState(0);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [fullPanel, setFullPanel] = useState<FullPanel>(() =>
    new URLSearchParams(window.location.search).get("panel") === "settings" ? "settings" : "editor",
  );
  const [storageSettings, setStorageSettings] = useState<StorageSettings | null>(
    null,
  );
  const [isChangingFolder, setIsChangingFolder] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [editingTitleNoteId, setEditingTitleNoteId] = useState<string | null>(
    null,
  );
  const [titleDraft, setTitleDraft] = useState("");
  const saveTimerRef = useRef<number | null>(null);
  const saveVersionRef = useRef(0);
  const dirtyNotesRef = useRef(new Set<string>());
  const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
  const widgetTitleRef = useRef<HTMLInputElement>(null);
  const fullTitleRef = useRef<HTMLInputElement>(null);
  const newFullNoteToFocusRef = useRef<string | null>(null);
  const isTitleEditCancelledRef = useRef(false);
  const notesRef = useRef(notes);
  notesRef.current = notes;
  const selectedNoteIdRef = useRef(selectedNoteId);
  selectedNoteIdRef.current = selectedNoteId;
  const saveChanges = (notesToSave: Note[], selection: string) => {
    const store = toPersistableStore(notesToSave, selection);
    if (accountStore) {
      store.notes = store.notes.filter((note) =>
        dirtyNotesRef.current.has(note.id) || note.id === store.selectedNoteId,
      );
    }
    return saveStore(store);
  };

  useEffect(() => () => {
    // Another window can sign out while this editor still has a debounced
    // change. Keep that draft in the old account cache for the next sign-in.
    if (!accountStore || dirtyNotesRef.current.size === 0) return;
    const store = toPersistableStore(notesRef.current, selectedNoteIdRef.current);
    store.notes = store.notes.filter((note) => dirtyNotesRef.current.has(note.id));
    void accountStore.save(store).catch(() => {});
  }, [accountStore]);

  useEffect(() => {
    let isMounted = true;

    const restoreStore = async () => {
      try {
        const store = await loadStore();
        const restoredNotes = sortByUpdatedAt(
          store.notes.filter((note) => note.deletedAt === null),
        );
        const fallbackSelectedNoteId =
          launchContext.requestedNoteId ?? store.selectedNoteId ?? restoredNotes[0]?.id;
        const shouldCreateDraft =
          launchContext.viewMode === "widget" &&
          (launchContext.forceNewNote || restoredNotes.length === 0);
        const draftNote = shouldCreateDraft ? createEmptyNote(cloudDefaults) : null;
        const startupNotes = draftNote ? [draftNote, ...restoredNotes] : restoredNotes;
        const startupSelectedNoteId = draftNote
          ? draftNote.id
          : (startupNotes.find((note) => note.id === fallbackSelectedNoteId)
              ?.id ?? startupNotes[0]?.id ?? "");

        if (!isMounted) return;

        setNotes(startupNotes);
        setSelectedNoteId(startupSelectedNoteId);
        setSaveStatus(restoredNotes.length > 0 ? "saved" : "idle");
        if (draftNote) {
          setTitleDraft("");
          setEditingTitleNoteId(draftNote.id);
        }
      } catch {
        const fallbackNote = createEmptyNote(cloudDefaults);

        if (!isMounted) return;

        setNotes([fallbackNote]);
        setSelectedNoteId(fallbackNote.id);
        setSaveStatus("failed");
      } finally {
        if (isMounted) {
          setHasLoadedStore(true);
        }
      }
    };

    void restoreStore();

    return () => {
      isMounted = false;
    };
  }, [cloudDefaults, launchContext, loadStore]);

  useEffect(() => {
    if (!hasLoadedStore) return;

    let unlistenTauriEvent: (() => void) | null = null;
    let isSubscribed = true;

    const reloadStoredNotes = async () => {
      try {
        const store = await loadStore();
        if (!isSubscribed) return;

        if (hasPendingSave) {
          const deletedIds = new Set(
            store.notes
              .filter((note) => note.deletedAt !== null)
              .map((note) => note.id),
          );
          if (deletedIds.size === 0) return;

          const remainingNotes = notesRef.current.filter(
            (note) => !deletedIds.has(note.id),
          );
          setNotes(remainingNotes);
          if (deletedIds.has(selectedNoteId)) {
            setSelectedNoteId(sortByUpdatedAt(remainingNotes)[0]?.id ?? "");
          }
          return;
        }

        const restoredNotes = sortByUpdatedAt(
          store.notes.filter((note) => note.deletedAt === null),
        );
        const currentDraft = notesRef.current.find(
          (note) => note.id === selectedNoteId && !isPersistableNote(note),
        );
        if (currentDraft && !store.notes.some((note) => note.id === currentDraft.id)) {
          restoredNotes.unshift(currentDraft);
        }
        const nextSelectedNoteId =
          [selectedNoteId, launchContext.requestedNoteId, store.selectedNoteId]
            .find((id): id is string => Boolean(id && restoredNotes.some((note) => note.id === id))) ??
          restoredNotes[0]?.id ??
          "";

        if (!isSubscribed) return;

        setNotes(restoredNotes);
        setSelectedNoteId(nextSelectedNoteId);
      } catch {
        if (isSubscribed) {
          setSaveStatus("failed");
        }
      }
    };

    const handleBrowserStorageChange = () => {
      void reloadStoredNotes();
    };

    const unsubscribeAccount = accountStore?.subscribe(handleBrowserStorageChange);
    if (accountStore && !hasPendingSave) void reloadStoredNotes();

    if (isTauriRuntime()) {
      void listen(NOTE_STORE_CHANGED_EVENT, () => {
        void reloadStoredNotes();
      }).then((unlisten) => {
        if (isSubscribed) unlistenTauriEvent = unlisten;
        else unlisten();
      });
    }

    window.addEventListener(
      NOTE_STORE_CHANGED_EVENT,
      handleBrowserStorageChange,
    );
    window.addEventListener("storage", handleBrowserStorageChange);

    return () => {
      isSubscribed = false;
      unsubscribeAccount?.();
      unlistenTauriEvent?.();
      window.removeEventListener(
        NOTE_STORE_CHANGED_EVENT,
        handleBrowserStorageChange,
      );
      window.removeEventListener("storage", handleBrowserStorageChange);
    };
  }, [
    accountStore,
    hasLoadedStore,
    hasPendingSave,
    launchContext.requestedNoteId,
    loadStore,
    selectedNoteId,
  ]);

  useEffect(() => {
    if (viewMode !== "full") return;

    let unlistenSelectEvent: (() => void) | null = null;
    let isSubscribed = true;

    if (isTauriRuntime()) {
      void listen<{ noteId: string }>("memo-select-note", ({ payload }) => {
        if (isSubscribed && payload.noteId) {
          setSelectedNoteId(payload.noteId);
          setFullPanel("editor");
        }
      }).then((unlisten) => {
        unlistenSelectEvent = unlisten;
      });
    }

    return () => {
      isSubscribed = false;
      unlistenSelectEvent?.();
    };
  }, [viewMode]);

  useEffect(() => {
    if (
      viewMode !== "full" ||
      fullPanel !== "editor" ||
      newFullNoteToFocusRef.current !== selectedNoteId
    ) {
      return;
    }

    fullTitleRef.current?.focus();
    newFullNoteToFocusRef.current = null;
  }, [viewMode, fullPanel, selectedNoteId]);

  useEffect(() => {
    if (viewMode !== "widget") return;

    let isMounted = true;
    let focusVersion = 0;
    let unlisten: (() => void) | undefined;
    const updateFocus = (focused: boolean) => {
      focusVersion += 1;
      if (isMounted) setIsWindowActive(focused);
    };
    const handleFocus = () => updateFocus(true);
    const handleBlur = () => updateFocus(false);
    window.addEventListener("focus", handleFocus);
    window.addEventListener("blur", handleBlur);

    if (isTauriRuntime()) {
      void (async () => {
        const currentWindow = getCurrentWindow();
        unlisten = await currentWindow.onFocusChanged(({ payload }) => updateFocus(payload));
        if (!isMounted) {
          unlisten();
          return;
        }
        const version = focusVersion;
        const focused = await currentWindow.isFocused();
        if (focusVersion === version) updateFocus(focused);
      })().catch((error) => console.warn("Could not read the widget focus state", error));
    }

    return () => {
      isMounted = false;
      unlisten?.();
      window.removeEventListener("focus", handleFocus);
      window.removeEventListener("blur", handleBlur);
    };
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== "widget" || !isTauriRuntime()) return;

    let isMounted = true;

    void getCurrentWindow()
      .isAlwaysOnTop()
      .then((isPinned) => {
        if (isMounted) setIsWindowPinned(isPinned);
      })
      .catch(() => {
        if (isMounted) setPinError(true);
      })
      .finally(() => {
        if (isMounted) setIsPinReady(true);
      });

    return () => {
      isMounted = false;
    };
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== "widget") return;

    if (!isTauriRuntime()) {
      window.name = selectedNoteId
        ? `memo-widget-${selectedNoteId}`
        : "memo-widget-empty";
    }
  }, [viewMode, selectedNoteId]);

  useEffect(() => {
    if (viewMode !== "widget" || !isTauriRuntime()) return;

    let isSubscribed = true;
    let unlistenRequest: (() => void) | null = null;

    void listen<WidgetIdentityRequest>(
      WIDGET_IDENTITY_REQUEST_EVENT,
      ({ payload }) => {
        if (!isSubscribed) return;
        void emitTo(payload.replyTo, WIDGET_IDENTITY_RESPONSE_EVENT, {
          requestId: payload.requestId,
          label: getCurrentWindow().label,
          noteId: selectedNoteIdRef.current || null,
        } satisfies WidgetIdentityResponse);
      },
    ).then((unlisten) => {
      if (isSubscribed) unlistenRequest = unlisten;
      else unlisten();
    });

    return () => {
      isSubscribed = false;
      unlistenRequest?.();
    };
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== "full" || !isTauriRuntime()) return;

    let isSubscribed = true;
    let unlistenResize: (() => void) | null = null;
    const currentWindow = getCurrentWindow();
    const refreshMaximized = () => {
      void currentWindow.isMaximized().then((maximized) => {
        if (isSubscribed) setIsFullWindowMaximized(maximized);
      });
    };

    refreshMaximized();
    void currentWindow.onResized(refreshMaximized).then((unlisten) => {
      if (isSubscribed) unlistenResize = unlisten;
      else unlisten();
    });

    return () => {
      isSubscribed = false;
      unlistenResize?.();
    };
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== "full") return;

    let isMounted = true;

    void loadStorageSettings()
      .then((settings) => {
        if (isMounted) setStorageSettings(settings);
      })
      .catch(() => {
        if (isMounted) setStorageSettings(null);
      });

    return () => {
      isMounted = false;
    };
  }, [viewMode]);

  const isEditingWidgetTitle =
    viewMode === "widget" &&
    editingTitleNoteId !== null &&
    editingTitleNoteId === selectedNoteId;

  useEffect(() => {
    if (!isEditingWidgetTitle) return;

    widgetTitleRef.current?.focus();
    widgetTitleRef.current?.select();
  }, [isEditingWidgetTitle]);

  useEffect(() => {
    if (!isTauriRuntime()) {
      window.name = viewMode === "full" ? "memo-full" : "memo-widget";
    }
  }, [viewMode]);

  useEffect(() => {
    const resizeWindow = async () => {
      try {
        const currentWindow = getCurrentWindow();
        const size = WINDOW_SIZES[viewMode];
        await currentWindow.setMinSize(new LogicalSize(size.minWidth, size.minHeight));
        await currentWindow.setSize(new LogicalSize(size.width, size.height));
        if (!launchContext.keepInitialPosition) {
          await currentWindow.center();
        }
      } catch {
        // Browser-only development does not expose the Tauri window API.
      }
    };

    void resizeWindow();
  }, [viewMode]);

  useEffect(() => {
    if (!hasLoadedStore || !hasPendingSave || deleteTargetId !== null) return;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    setSaveStatus("saving");

    const saveVersion = saveVersionRef.current + 1;
    saveVersionRef.current = saveVersion;

    saveTimerRef.current = window.setTimeout(() => {
      void saveChanges(notes, selectedNoteId)
        .then(() => {
          if (saveVersionRef.current !== saveVersion) return;

          dirtyNotesRef.current.clear();
          onPendingEdit?.(false);
          setSaveStatus("saved");
          setHasPendingSave(false);
        })
        .catch(() => {
          if (saveVersionRef.current !== saveVersion) return;

          setSaveStatus("failed");
        });
    }, 500);

    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [
    deleteTargetId,
    hasLoadedStore,
    hasPendingSave,
    notes,
    saveAttempt,
    saveStore,
    selectedNoteId,
  ]);

  const selectedNote = notes.find((note) => note.id === selectedNoteId) ?? null;
  const activeNotes = useMemo(
    () => sortByUpdatedAt(notes.filter((note) => note.deletedAt === null)),
    [notes],
  );

  const filteredNotes = useMemo(
    () => filterNotes(activeNotes, searchQuery),
    [activeNotes, searchQuery],
  );

  const counts = useMemo(
    () => countCharacters(selectedNote?.content ?? ""),
    [selectedNote?.content],
  );

  const markStoreDirty = (id: string) => {
    dirtyNotesRef.current.add(id);
    saveVersionRef.current += 1;
    onPendingEdit?.(true);
    setHasPendingSave(true);
    setSaveStatus("saving");
  };

  const updateSelectedNote = (updates: Partial<Pick<Note, "title" | "content">>) => {
    if (!selectedNote) return;

    setNotes((currentNotes) =>
      currentNotes.map((note) =>
        note.id === selectedNote.id
          ? {
              ...note,
              ...updates,
              updatedAt: new Date(Math.max(Date.now(), Date.parse(note.updatedAt) + 1)).toISOString(),
            }
          : note,
      ),
    );
    markStoreDirty(selectedNote.id);
  };

  const handleCreateWidgetNote = () => {
    void openNewWidgetMemoWindow();
  };

  const handleCreateFullNote = () => {
    if (!hasLoadedStore) return;

    const draftNote = createEmptyNote(cloudDefaults);
    newFullNoteToFocusRef.current = draftNote.id;
    setNotes((currentNotes) => [draftNote, ...currentNotes]);
    setSelectedNoteId(draftNote.id);
    setSearchQuery("");
    setMarkdownViewMode("preview");
    setFullPanel("editor");
    markStoreDirty(draftNote.id);
  };

  const handleSelectNote = (noteId: string) => {
    setSelectedNoteId(noteId);
    setHasPendingSave(true);
    setFullPanel("editor");
  };

  const handleStartTitleEdit = () => {
    if (!selectedNote) return;

    isTitleEditCancelledRef.current = false;
    setTitleDraft(selectedNote.title);
    setEditingTitleNoteId(selectedNote.id);
  };

  const handleCommitTitleEdit = () => {
    if (isTitleEditCancelledRef.current || editingTitleNoteId === null) return;

    const nextTitle = titleDraft.trim();

    if (selectedNote && nextTitle !== selectedNote.title) {
      updateSelectedNote({ title: nextTitle });
    }
    setEditingTitleNoteId(null);
  };

  const handleCancelTitleEdit = () => {
    isTitleEditCancelledRef.current = true;
    setEditingTitleNoteId(null);
  };

  const handleTitleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Enter") {
      event.preventDefault();
      handleCommitTitleEdit();
    }

    if (event.key === "Escape") {
      event.preventDefault();
      handleCancelTitleEdit();
    }
  };

  const reloadFromStorage = async (preferredNoteId: string) => {
    const store = await loadStore();
    const restoredNotes = sortByUpdatedAt(
      store.notes.filter((note) => note.deletedAt === null),
    );

    setNotes(restoredNotes);
    setSelectedNoteId(
      restoredNotes.find((note) => note.id === preferredNoteId)?.id ??
        restoredNotes[0]?.id ??
        "",
    );
  };

  const handleChangeFolder = async () => {
    if (isChangingFolder) return;

    setFolderError(null);

    try {
      const selectedFolder = await openFolderDialog({
        directory: true,
        multiple: false,
        defaultPath: storageSettings?.effectiveDir,
        title: "메모 저장 폴더 선택",
      });

      if (typeof selectedFolder !== "string") return;

      setIsChangingFolder(true);

      if (hasPendingSave && !(await persistCurrentStore())) {
        setFolderError("저장하지 못해 폴더를 바꾸지 않았어요. 다시 시도해 주세요.");
        return;
      }

      setStorageSettings(await changeStorageDir(selectedFolder));
      await reloadFromStorage(selectedNoteId);
    } catch {
      setFolderError("폴더를 바꾸지 못했어요. 다른 폴더를 선택해 주세요.");
    } finally {
      setIsChangingFolder(false);
    }
  };

  const handleRetrySave = () => {
    setHasPendingSave(true);
    setSaveAttempt((currentAttempt) => currentAttempt + 1);
  };

  const handleOpenDeleteModal = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (!selectedNote) return;

    deleteTriggerRef.current = event.currentTarget;
    setDeleteError(null);
    setDeleteTargetId(selectedNote.id);
  };

  const handleCancelDelete = () => {
    setDeleteTargetId(null);
    setDeleteError(null);
    window.requestAnimationFrame(() => deleteTriggerRef.current?.focus());
  };

  const handleConfirmDelete = async () => {
    const targetNote = notes.find((note) => note.id === deleteTargetId);
    if (!targetNote || isDeleting) return;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    saveVersionRef.current += 1;

    const deletedAt = new Date().toISOString();
    const nextNotes = notes.map((note) =>
      note.id === targetNote.id
        ? { ...note, deletedAt, updatedAt: deletedAt }
        : note,
    );
    const nextActiveNotes = sortByUpdatedAt(
      nextNotes.filter((note) => note.deletedAt === null),
    );
    const nextSelectedNoteId =
      selectedNoteId === targetNote.id
        ? (nextActiveNotes[0]?.id ?? "")
        : selectedNoteId;

    setIsDeleting(true);
    setDeleteError(null);
    setSaveStatus("saving");

    try {
      dirtyNotesRef.current.add(targetNote.id);
      await saveChanges(nextNotes, nextSelectedNoteId);
      dirtyNotesRef.current.clear();
      onPendingEdit?.(false);
      setNotes(nextNotes);
      setSelectedNoteId(nextSelectedNoteId);
      setHasPendingSave(false);
      setSaveStatus("saved");
      setDeleteTargetId(null);
    } catch {
      setSaveStatus("failed");
      setDeleteError("메모를 삭제하지 못했어요. 다시 시도해 주세요.");
    } finally {
      setIsDeleting(false);
    }
  };

  const persistCurrentStore = async () => {
    if (!hasLoadedStore) return false;

    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }

    try {
      setSaveStatus("saving");
      const saveVersion = ++saveVersionRef.current;
      await saveChanges(notes, selectedNoteId);
      if (saveVersion !== saveVersionRef.current) return false;
      dirtyNotesRef.current.clear();
      onPendingEdit?.(false);
      setHasPendingSave(false);
      setSaveStatus("saved");
      return true;
    } catch {
      setSaveStatus("failed");
      return false;
    }
  };

  const handleOpenFullMemoWindow = async () => {
    if (hasPendingSave && !(await persistCurrentStore())) return;

    await openFullMemoWindow(selectedNote?.id);
  };

  const handleOpenSelectedWidgetWindow = async () => {
    if (hasPendingSave && !(await persistCurrentStore())) return;

    await openWidgetMemoWindow(selectedNote?.id);
  };

  const handleCloseWindow = async () => {
    if (hasPendingSave && !(await persistCurrentStore())) return;

    try {
      await getCurrentWindow().destroy();
    } catch {
      try {
        await getCurrentWindow().close();
      } catch {
        window.close();
      }
    }
  };

  const handleToggleWindowPin = async () => {
    if (!isPinReady || isPinUpdating || !isTauriRuntime()) return;

    setIsPinUpdating(true);
    setPinError(false);
    const nextPinned = !isWindowPinned;

    try {
      await getCurrentWindow().setAlwaysOnTop(nextPinned);
      setIsWindowPinned(nextPinned);
    } catch {
      setPinError(true);
    } finally {
      setIsPinUpdating(false);
    }
  };

  const handleMinimizeFullWindow = async () => {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().minimize();
  };

  const handleToggleFullWindowMaximize = async () => {
    if (!isTauriRuntime()) return;
    const currentWindow = getCurrentWindow();
    await currentWindow.toggleMaximize();
    setIsFullWindowMaximized(await currentWindow.isMaximized());
  };

  const handleStartWindowDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!isTauriRuntime() || event.button !== 0) return;

    const target = event.target as HTMLElement;
    if (target.closest("button, input, textarea")) return;

    event.preventDefault();
    void getCurrentWindow().startDragging().catch((error) => {
      console.warn("Could not start window drag", error);
    });
  };

  const handleBrowserCloseWindow = () => {
    if (!isTauriRuntime()) {
      window.close();
    }
  };

  const saveStatusContent =
    saveStatus === "failed" ? (
      <button
        className="status-retry-button"
        type="button"
        title={getSaveStatusText(saveStatus)}
        onClick={handleRetrySave}
      >
        {getSaveStatusText(saveStatus)}
      </button>
    ) : (
      <span title={getSaveStatusText(saveStatus)}>{getSaveStatusText(saveStatus)}</span>
    );

  const deleteModal = deleteTargetId && (
    <DeleteConfirmationModal
      isDeleting={isDeleting}
      error={deleteError}
      onCancel={handleCancelDelete}
      onConfirm={() => {
        void handleConfirmDelete();
      }}
    />
  );

  if (viewMode === "widget") {
    return (
      <main className="app-shell widget-mode" data-active={isWindowActive}>
        <section className="widget-view" aria-label="위젯형 빠른 메모">
          <header
            className="app-header widget-header"
            onPointerDown={handleStartWindowDrag}
          >
            <button
              className={`icon-button pin-button${pinError ? " pin-button-error" : ""}`}
              type="button"
              aria-label={
                pinError
                  ? "상단 고정 변경 실패, 다시 시도"
                  : isWindowPinned
                    ? "상단 고정 해제"
                    : "상단 고정"
              }
              aria-pressed={isWindowPinned}
              title={
                !isTauriRuntime()
                  ? "상단 고정은 데스크톱 앱에서 사용할 수 있어요"
                  : pinError
                    ? "상단 고정을 변경하지 못했어요. 다시 시도해 주세요"
                    : isWindowPinned
                      ? "상단 고정 해제"
                      : "상단 고정"
              }
              disabled={!isTauriRuntime() || !isPinReady || isPinUpdating}
              onClick={() => {
                void handleToggleWindowPin();
              }}
            >
              {isWindowPinned ? (
                <img src="/pin-pinned.svg" alt="" draggable={false} />
              ) : (
                <img
                  className="pin-icon-unpinned"
                  src="/widget-pin.svg"
                  alt=""
                  draggable={false}
                />
              )}
            </button>
            <div className="widget-title-slot">
              {isEditingWidgetTitle ? (
                <div className="widget-title-edit">
                  <input
                    ref={widgetTitleRef}
                    className="widget-title-input"
                    value={titleDraft}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onKeyDown={handleTitleKeyDown}
                    onBlur={handleCommitTitleEdit}
                    placeholder="제목 없음"
                    aria-label="메모 제목"
                  />
                  <button
                    className="icon-button title-confirm-button"
                    type="button"
                    aria-label="제목 저장"
                    title="제목 저장"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={handleCommitTitleEdit}
                  >
                    <Check size={12} aria-hidden="true" />
                  </button>
                </div>
              ) : (
                <div className="widget-title-area">
                  <h1
                    className={`widget-title ${
                      selectedNote?.title.trim() ? "" : "placeholder"
                    }`}
                  >
                    {selectedNote ? getNoteTitle(selectedNote) : "스미듯"}
                  </h1>
                  <button
                    className="icon-button title-edit-button"
                    type="button"
                    aria-label="제목 수정"
                    title="제목 수정"
                    disabled={!selectedNote}
                    onClick={handleStartTitleEdit}
                  >
                    <img src="/widget-edit.svg" alt="" draggable={false} />
                  </button>
                </div>
              )}
            </div>
            <button
              className="icon-button close-button"
              type="button"
              aria-label="닫기"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => {
                void handleCloseWindow();
                handleBrowserCloseWindow();
              }}
            >
              <img src="/widget-close.svg" alt="" draggable={false} />
            </button>
          </header>

          <div className="widget-editor">
            {selectedNote ? (
              <div className="widget-body-shell">
                <MarkdownRichEditor
                  key={selectedNote.id}
                  className="widget-markdown-editor"
                  content={selectedNote.content}
                  onChange={(content) => updateSelectedNote({ content })}
                />
              </div>
            ) : (
              <div className="empty-widget">
                <p>아직 메모가 없어요.</p>
                <button
                  className="text-button"
                  type="button"
                  onClick={handleCreateWidgetNote}
                >
                  새 메모 만들기
                </button>
              </div>
            )}
          </div>

          <footer className="widget-footer">
            <button
              className="icon-button"
              type="button"
              aria-label="전체 메모 열기"
              title="전체 메모 열기"
              onClick={() => {
                void handleOpenFullMemoWindow();
              }}
            >
              <img src="/widget-list.svg" alt="" draggable={false} />
            </button>
            <div className="widget-meta" aria-live="polite">
              {saveStatusContent}
              <span className="widget-character-count">
                공백 포함 {counts.withSpaces}자 / 제외 {counts.withoutSpaces}자
              </span>
            </div>
            <button
              className="icon-button"
              type="button"
              aria-label="새 메모"
              title="새 메모"
              onClick={handleCreateWidgetNote}
            >
              <img src="/widget-plus.svg" alt="" draggable={false} />
            </button>
          </footer>
        </section>
        {isTauriRuntime() && WIDGET_RESIZE_DIRECTIONS.map((direction) => (
          <div
            key={direction}
            className="widget-resize-handle"
            data-direction={direction}
            aria-hidden="true"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              event.stopPropagation();
              void getCurrentWindow().startResizeDragging(direction).catch((error) => {
                console.warn("Could not start window resize", error);
              });
            }}
          />
        ))}
        {deleteModal}
      </main>
    );
  }

  return (
    <main className={`app-shell${isFullWindowMaximized ? " full-window-maximized" : ""}`}>
      <section className="full-view" aria-label="전체 메모 관리">
        <header
          className="app-header full-header"
          onPointerDown={handleStartWindowDrag}
        >
          <div className="brand-lockup">
            <img className="brand-logo" src={brandLogo} alt="" draggable={false} />
            <h1>스미듯</h1>
            <span className="brand-context">전체 메모</span>
          </div>
          <div className="drag-region" />
          <div className="header-actions">
            {fullPanel === "editor" && (
              <>
                <button
                  className="text-button"
                  type="button"
                  onClick={async () => {
                    if (!hasPendingSave || await persistCurrentStore()) setFullPanel("settings");
                  }}
                >
                  설정
                </button>
                <button
                  className="text-button"
                  type="button"
                  onClick={() => {
                    void handleOpenSelectedWidgetWindow();
                  }}
                >
                  위젯으로
                </button>
              </>
            )}
            <button
              className="text-button"
              type="button"
              disabled={!hasLoadedStore}
              onClick={handleCreateFullNote}
            >
              새 메모
            </button>
            <div className="full-window-controls" role="group" aria-label="창 제어">
              <button
                className="icon-button"
                type="button"
                aria-label="최소화"
                title="최소화"
                disabled={!isTauriRuntime()}
                onClick={() => { void handleMinimizeFullWindow(); }}
              >
                <Minus size={16} aria-hidden="true" />
              </button>
              <button
                className="icon-button"
                type="button"
                aria-label={isFullWindowMaximized ? "창 복원" : "최대화"}
                title={isFullWindowMaximized ? "창 복원" : "최대화"}
                disabled={!isTauriRuntime()}
                onClick={() => { void handleToggleFullWindowMaximize(); }}
              >
                {isFullWindowMaximized ? (
                  <Copy size={14} aria-hidden="true" />
                ) : (
                  <Square size={14} aria-hidden="true" />
                )}
              </button>
              <button
                className="icon-button close-button"
                type="button"
                aria-label="닫기"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => {
                  void handleCloseWindow();
                  handleBrowserCloseWindow();
                }}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        </header>

        <aside className="memo-sidebar">
          <label className="field-label" htmlFor="memo-search">
            메모 검색
          </label>
          <div className="search-field">
            <Search size={15} aria-hidden="true" />
            <input
              id="memo-search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="검색어 입력"
            />
          </div>

          <div className="list-label">최근 수정순</div>
          <div className="memo-list" aria-label="메모 목록">
            {filteredNotes.length > 0 ? (
              filteredNotes.map((note) => (
                <button
                  className={`memo-list-item ${
                    fullPanel === "editor" && note.id === selectedNoteId
                      ? "selected"
                      : ""
                  }`}
                  type="button"
                  key={note.id}
                  onClick={() => handleSelectNote(note.id)}
                >
                  <span className="memo-list-title">
                    <strong>{getNoteTitle(note)}</strong>
                    {storageIcon?.(note)}
                  </span>
                  <span>{formatRelativeTime(note.updatedAt)}</span>
                  <small>{getPreview(note)}</small>
                </button>
              ))
            ) : (
              <p className="empty-list">
                {getEmptyListMessage(activeNotes.length, searchQuery)}
              </p>
            )}
          </div>
        </aside>

        {fullPanel === "settings" ? (
          <SettingsPanel
            storageDir={storageSettings?.effectiveDir ?? null}
            isFolderChangeAvailable={storageSettings !== null}
            isChangingFolder={isChangingFolder}
            folderError={folderError}
            onKeepAccountNotesLocally={onKeepAccountNotesLocally}
            onChangeFolder={() => {
              void handleChangeFolder();
            }}
          />
        ) : (
        <section className="full-editor" aria-label="선택한 메모 편집">
          {selectedNote ? (
            <>
              <input
                id="full-title"
                aria-label="메모 제목"
                ref={fullTitleRef}
                className="full-title-input"
                value={selectedNote.title}
                onChange={(event) =>
                  updateSelectedNote({ title: event.target.value })
                }
                placeholder="제목 없음"
              />

              {markdownViewMode === "source" ? (
                <textarea
                  id="full-body"
                  aria-label="메모 본문"
                  className="full-body-input"
                  value={selectedNote.content}
                  onChange={(event) =>
                    updateSelectedNote({ content: event.target.value })
                  }
                  placeholder="여기에 바로 메모를 입력하세요."
                />
              ) : (
                <MarkdownRichEditor
                  key={selectedNote.id}
                  className="full-body-preview"
                  content={selectedNote.content}
                  onChange={(content) => updateSelectedNote({ content })}
                  editorId="full-body"
                />
              )}

              <div className="editor-actions">
                <MarkdownViewToggle
                  mode={markdownViewMode}
                  onModeChange={setMarkdownViewMode}
                />

                <button
                  className="full-delete-button"
                  type="button"
                  onClick={handleOpenDeleteModal}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  삭제
                </button>
              </div>

              <div className="full-status-row">
                <div className="full-status-info">
                  <span aria-live="polite">{saveStatusContent}</span>
                  {noteStorage?.(
                    selectedNote,
                    () => hasPendingSave ? persistCurrentStore() : Promise.resolve(true),
                    reloadFromStorage,
                  )}
                </div>
                <span className="full-character-count" aria-live="polite">
                  공백 포함 {counts.withSpaces}자 / 제외 {counts.withoutSpaces}자
                </span>
              </div>
            </>
          ) : (
            <div className="empty-editor">
              <p>아직 선택된 메모가 없어요.</p>
              <button
                className="text-button"
                type="button"
                disabled={!hasLoadedStore}
                onClick={handleCreateFullNote}
              >
                새 메모 만들기
              </button>
            </div>
          )}
        </section>
        )}
      </section>
      {deleteModal}
    </main>
  );
}

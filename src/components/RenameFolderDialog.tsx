import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pencil, X } from 'lucide-react';
import { folderDisplayName, validateFolderName } from '../services/folderRename';

interface RenameFolderDialogProps {
  /** Absolute path of the folder being renamed. */
  folderPath: string;
  /** True while the rename IPC + relocation is running. */
  busy?: boolean;
  /** Error returned by the last attempt (kept open so the user can fix it). */
  error?: string | null;
  onCancel: () => void;
  onConfirm: (newName: string) => void | Promise<void>;
}

/**
 * Small modal for entering a folder's new name.
 *
 * Electron does not implement `window.prompt()`, so both folder-management
 * surfaces (the sidebar tree and Settings → Folders) share this dialog.
 */
export default function RenameFolderDialog({
  folderPath,
  busy = false,
  error = null,
  onCancel,
  onConfirm,
}: RenameFolderDialogProps) {
  const currentName = folderDisplayName(folderPath);
  const [name, setName] = useState(currentName);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setName(folderDisplayName(folderPath));
    setLocalError(null);
  }, [folderPath]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [folderPath]);

  const submit = () => {
    if (busy) return;
    const validation = validateFolderName(name);
    if (!validation.valid) {
      setLocalError(validation.error ?? 'Invalid folder name.');
      return;
    }
    setLocalError(null);
    void onConfirm(name.trim());
  };

  const shownError = localError ?? error;

  const dialog = (
    <div
      className="fixed inset-0 z-[160] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={(event) => {
        event.stopPropagation();
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Rename Folder"
        className="w-full max-w-md rounded-xl border border-gray-700 bg-gray-900 p-5 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <Pencil className="w-4 h-4 text-blue-700 dark:text-blue-400" />
            <h3 className="text-base font-semibold text-gray-100">Rename Folder</h3>
          </div>
          <button
            type="button"
            onClick={() => !busy && onCancel()}
            disabled={busy}
            className="p-1 rounded text-gray-400 hover:text-gray-100 hover:bg-gray-800 transition-colors disabled:opacity-50"
            title="Cancel"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="mt-2 truncate text-xs text-gray-500" title={folderPath}>
          {folderPath}
        </p>

        <label htmlFor="rename-folder-input" className="sr-only">
          New folder name
        </label>
        <input
          id="rename-folder-input"
          ref={inputRef}
          type="text"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            if (localError) setLocalError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              if (!busy) onCancel();
            }
          }}
          disabled={busy}
          className="mt-4 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 py-2 text-sm text-gray-100 outline-none focus:border-blue-500 disabled:opacity-60"
          aria-label="New folder name"
          aria-invalid={shownError ? true : undefined}
        />

        {shownError && (
          <p className="mt-2 text-xs text-red-600 dark:text-red-400" role="alert">
            {shownError}
          </p>
        )}

        <p className="mt-3 text-xs leading-relaxed text-gray-500">
          Images in this folder keep their metadata, tags, favorites and AI
          indexes — nothing is re-parsed or reprocessed.
        </p>

        <div className="mt-4 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg bg-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-600 transition-colors disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className="rounded-lg bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors disabled:opacity-50"
          >
            {busy ? 'Renaming…' : 'Rename'}
          </button>
        </div>
      </div>
    </div>
  );

  // Portal out of the sidebar / settings modal: both sit inside
  // `backdrop-blur` ancestors, which become the containing block for
  // `position: fixed` descendants and would clip the dialog to the sidebar.
  return typeof document !== 'undefined'
    ? createPortal(dialog, document.body)
    : dialog;
}

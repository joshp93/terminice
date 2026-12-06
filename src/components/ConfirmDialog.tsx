import { useEffect, useRef } from "react";

/** Props for {@link ConfirmDialog}. */
export type ConfirmDialogProps = {
  /** The question being asked. */
  title: string;
  /** The consequence of confirming it. */
  message: string;
  /** The confirm button's label. */
  confirmLabel: string;
  /** Called when the reader confirms. */
  onConfirm: () => void;
  /** Called when the reader cancels, closes or presses Escape. */
  onCancel: () => void;
};

/**
 * Asks before an action that changes what the window is driving.
 *
 * The cancel button takes the keyboard as it opens, because the safe answer is
 * the one a reader who is not sure should land on.
 *
 * @param props - The question, its consequence, and the two handlers.
 * @returns The rendered dialog.
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    cancelRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onCancel]);

  return (
    <div className="confirm-backdrop">
      <div
        className="confirm-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-message"
      >
        <h2 className="confirm-title" id="confirm-title">
          {title}
        </h2>
        <p className="confirm-message" id="confirm-message">
          {message}
        </p>
        <div className="confirm-actions">
          <button type="button" className="confirm-cancel" ref={cancelRef} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="confirm-accept green-button" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

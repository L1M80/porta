import {
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useAction } from "../../hooks/useAction";
import { Problem } from "./Problem";

interface ModalProps {
  /** The look of the layer that covers the page. */
  className: string;
  style?: CSSProperties;
  /** The name of the window, or the ID of the element that has it. */
  label?: string;
  labelledBy?: string;
  /** The human can write at once. Else a phone would open its keyboard. */
  startsWithField?: boolean;
  /** The human has closed it, or wants to. */
  onClose: () => void;
  children: ReactNode;
}

/** A window above the page. The browser keeps the focus inside. */
export function Modal({
  className,
  style,
  label,
  labelledBy,
  startsWithField = false,
  onClose,
  children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  /** Else it is the end of a selection, or only closes a list in the window. */
  const isPressedBeside = useRef(false);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    // The focus goes back to where it was. After a click, that would leave a
    // frame around the button.
    const before = document.activeElement as HTMLElement | null;
    if (!before?.matches(":focus-visible")) before?.blur();
    dialog.toggleAttribute("autofocus", !startsWithField);
    dialog.showModal();
    return () => dialog.close();
  }, [startsWithField]);

  return (
    <dialog
      ref={ref}
      className={`overlay ${className}`}
      style={style}
      tabIndex={-1}
      aria-label={label}
      aria-labelledby={labelledBy}
      // The browser does it with Escape. In strict mode it is open again by now.
      onClose={() => ref.current?.open === false && onClose()}
      // The layer itself is only hit beside the window.
      onPointerDown={({ target, currentTarget }) => {
        isPressedBeside.current =
          target === currentTarget &&
          !currentTarget.querySelector("[role=combobox][aria-expanded=true]");
      }}
      onClick={({ target, currentTarget }) => {
        if (target === currentTarget && isPressedBeside.current) onClose();
      }}
    >
      {children}
    </dialog>
  );
}

interface DialogProps {
  title: string;
  /** It has controls with names, which are read line by line. */
  isForm?: boolean;
  onClose: () => void;
  children: ReactNode;
}

/** A window with a title, for a form or a question. */
export function Dialog({
  title,
  isForm = false,
  onClose,
  children,
}: DialogProps) {
  const titleId = useId();
  return (
    <Modal className="modal-overlay" labelledBy={titleId} onClose={onClose}>
      <div className={`modal-card ${isForm ? "form" : ""}`}>
        <h2 id={titleId} className="modal-title">
          {title}
        </h2>
        {children}
      </div>
    </Modal>
  );
}

interface ConfirmDialogProps {
  question: string;
  /** What will be gone, and what stays. */
  children?: ReactNode;
  /** The name of the button that does it. */
  action: string;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}

/** Asks before something is done that nobody can undo. */
export function ConfirmDialog({
  question,
  children,
  action,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const { problem, busy, run } = useAction();
  const confirm = async () => {
    if (await run(onConfirm)) onClose();
  };
  return (
    <Dialog title={question} onClose={onClose}>
      {children && <p className="modal-body">{children}</p>}
      {problem && <Problem>{problem}</Problem>}
      <div className="modal-actions">
        <button
          type="button"
          className="modal-btn modal-btn-secondary"
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="modal-btn modal-btn-primary"
          disabled={busy}
          onClick={() => void confirm()}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}

import {
  useId,
  useLayoutEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useAction } from "../../hooks/useAction";
import { IconX } from "../Icons";
import { IconButton } from "./IconButton";
import { Problem } from "./Problem";

interface ModalProps {
  className?: string;
  /** Where the window stands, if only the caller knows it. */
  style?: CSSProperties;
  /** The name of the window, or the ID of the element that has it. */
  label?: string;
  labelledBy?: string;
  /** The human has closed it, or wants to. */
  onClose: () => void;
  children: ReactNode;
}

/** A window above the page. The browser keeps the focus inside. */
export function Modal({
  className = "",
  style,
  label,
  labelledBy,
  onClose,
  children,
}: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Gives the focus back to where it was.
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      style={style}
      aria-label={label}
      aria-labelledby={labelledBy}
      // The browser does it with Escape. In strict mode it is open again by now.
      onClose={() => ref.current?.open === false && onClose()}
      // The window itself is only hit outside of its content.
      onMouseDown={(event) => event.target === ref.current && onClose()}
    >
      {children}
    </dialog>
  );
}

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** A window with a title, for a form or a question. */
export function Dialog({ title, onClose, children }: DialogProps) {
  const titleId = useId();
  return (
    <Modal className="dialog" labelledBy={titleId} onClose={onClose}>
      <div className="dialog-content">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <IconButton
            icon={<IconX size={14} />}
            label="Close"
            onClick={onClose}
          />
        </header>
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
      {children && <p>{children}</p>}
      {problem && <Problem>{problem}</Problem>}
      <div className="dialog-actions">
        <button type="button" className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn danger primary"
          disabled={busy}
          onClick={() => void confirm()}
        >
          {action}
        </button>
      </div>
    </Dialog>
  );
}

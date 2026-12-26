import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { IconX } from "./Icons";

interface Props {
  title: string;
  /** The human has closed it, or wants to. */
  onClose: () => void;
  children: ReactNode;
}

/** A modal window. The browser keeps the focus inside while it is open. */
export function Dialog({ title, onClose, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Gives the focus back to where it was.
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      // The browser does it with Escape. In strict mode it is open again by now.
      onClose={() => ref.current?.open === false && onClose()}
      // The dialog itself is only hit outside of its content.
      onMouseDown={(event) => event.target === ref.current && onClose()}
    >
      <div className="dialog-content">
        <header className="dialog-header">
          <h2 id={titleId}>{title}</h2>
          <button
            type="button"
            className="msg-action-btn"
            aria-label="Close"
            onClick={onClose}
          >
            <IconX size={14} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

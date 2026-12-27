import { useState, type CSSProperties } from "react";
import { IconMore } from "../Icons";
import { Modal } from "./Dialog";
import { IconButton } from "./IconButton";

export interface MenuItem {
  label: string;
  onClick: () => void;
  /** It ends something. */
  danger?: boolean;
}

interface Props {
  /** The name of the button, and of the list that it opens. */
  label: string;
  items: MenuItem[];
  className?: string;
}

/** Between the button and the list. */
const GAP = 4;

/** Beside the button, where the screen has more room. */
function placeBeside(button: Element): CSSProperties {
  const { top, right, bottom, left } = button.getBoundingClientRect();
  const { innerWidth: width, innerHeight: height } = window;
  return {
    ...(top + bottom < height
      ? { top: bottom + GAP }
      : { bottom: height - top + GAP }),
    ...(left + right < width ? { left } : { right: width - right }),
  };
}

/** A button that opens a small list of things to do. */
export function Menu({ label, items, className }: Props) {
  /** Where the list stands, as long as it is open. */
  const [place, setPlace] = useState<CSSProperties>();
  const close = () => setPlace(undefined);
  return (
    <>
      <IconButton
        className={className}
        icon={<IconMore size={14} />}
        label={label}
        aria-haspopup="dialog"
        aria-expanded={!!place}
        onClick={({ currentTarget }) => setPlace(placeBeside(currentTarget))}
      />
      {place && (
        <Modal className="menu" style={place} label={label} onClose={close}>
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className={`menu-item ${item.danger ? "danger" : ""}`}
              onClick={() => {
                close();
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </Modal>
      )}
    </>
  );
}

import { useEffect, useRef, useState } from "react";
import { IconMore } from "../Icons";
import { IconButton } from "./IconButton";

interface Props {
  /** The name of the button. */
  label: string;
  items: { label: string; onClick: () => void }[];
}

/** A button that opens a small list of things to do. */
export function Menu({ label, items }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [isOpen, setOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = ({ target }: PointerEvent) => {
      // The button is beside the list, and closes it by itself.
      if (!list.current?.parentElement?.contains(target as Node))
        setOpen(false);
    };
    const onKeyDown = ({ key }: KeyboardEvent) =>
      key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  return (
    <>
      <IconButton
        className="sidebar-item-menu-btn"
        icon={<IconMore size={13} />}
        label={label}
        aria-expanded={isOpen}
        onClick={(event) => {
          event.stopPropagation(); // What is around it opens something else.
          setOpen(!isOpen);
        }}
      />
      {isOpen && (
        <div ref={list} className="context-menu">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className="context-menu-item danger"
              onClick={(event) => {
                event.stopPropagation();
                setOpen(false);
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

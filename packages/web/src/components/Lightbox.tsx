import { useRef, useState, type TouchEvent } from "react";
import { IconX } from "./Icons";
import { Modal } from "./ui/Dialog";
import { IconButton } from "./ui/IconButton";

const DISMISS_THRESHOLD = 120;

interface Props {
  src: string;
  onClose: () => void;
}

/** One picture on the whole screen. A swipe down closes it, too. */
export function Lightbox({ src, onClose }: Props) {
  /** How far a finger has pulled the picture down. */
  const [dragY, setDragY] = useState(0);
  /** Where the finger began. Two of them do not pull. */
  const startY = useRef(Infinity);

  const handleTouchStart = ({ touches }: TouchEvent) => {
    startY.current = touches.length === 1 ? touches[0].clientY : Infinity;
  };
  const handleTouchMove = ({ touches }: TouchEvent) =>
    setDragY(Math.max(0, touches[0].clientY - startY.current));
  const handleTouchEnd = () => {
    if (dragY > DISMISS_THRESHOLD) onClose();
    else setDragY(0);
  };

  const progress = Math.min(dragY / DISMISS_THRESHOLD, 1);
  return (
    <Modal className="lightbox" label="Picture" onClose={onClose}>
      <div className="lightbox-overlay" onClick={onClose}>
        <img
          src={src}
          className={`lightbox-img ${dragY > 0 ? "dragged" : ""}`}
          alt="Expanded"
          style={{
            transform: `translateY(${dragY}px) scale(${1 - progress * 0.1})`,
          }}
          onClick={(e) => e.stopPropagation()}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
        />
      </div>
      <IconButton
        className="lightbox-close"
        icon={<IconX size={14} />}
        label="Close"
        onClick={onClose}
      />
    </Modal>
  );
}

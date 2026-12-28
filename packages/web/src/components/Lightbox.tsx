import { useRef, useState, type TouchEvent } from "react";
import { Modal } from "./ui/Dialog";

const DISMISS_THRESHOLD = 120;

interface Props {
  src: string;
  onClose: () => void;
}

/** One picture on the whole screen. A swipe down closes it, too. */
export function Lightbox({ src, onClose }: Props) {
  /** How far a finger has pulled the picture down. */
  const [dragY, setDragY] = useState(0);
  const [isDragging, setDragging] = useState(false);
  /** Where the finger began. Two of them do not pull. */
  const startY = useRef(Infinity);

  const handleTouchStart = ({ touches }: TouchEvent) => {
    startY.current = touches.length === 1 ? touches[0].clientY : Infinity;
    setDragging(true);
  };
  const handleTouchMove = ({ touches }: TouchEvent) =>
    setDragY(Math.max(0, touches[0].clientY - startY.current));
  const handleTouchEnd = () => {
    setDragging(false);
    if (dragY > DISMISS_THRESHOLD) onClose();
    else setDragY(0);
  };

  const progress = Math.min(dragY / DISMISS_THRESHOLD, 1);
  return (
    <Modal
      className="lightbox-overlay"
      style={{ backgroundColor: `rgba(0, 0, 0, ${0.9 - progress * 0.5})` }}
      label="Picture"
      onClose={onClose}
    >
      <img
        src={src}
        className="lightbox-img"
        alt="Expanded"
        style={{
          transform: `translateY(${dragY}px) scale(${1 - progress * 0.1})`,
          transition: isDragging ? "none" : "transform 0.25s ease-out",
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      />
    </Modal>
  );
}

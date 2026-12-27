/** Something loads. */
export const Spinner = () => (
  <div className="loading-spinner" role="status" aria-label="Loading" />
);

/** Somebody is at work. The words next to it say who, and on what. */
export const TypingDots = () => (
  <div className="typing-indicator" aria-hidden="true">
    <span />
    <span />
    <span />
  </div>
);

/** Something loads. */
export const Spinner = () => (
  <div className="loading-spinner" role="status" aria-label="Loading" />
);

/** Somebody is at work. */
export const Dots = () => (
  <span className="typing-indicator" aria-hidden="true">
    <span />
    <span />
    <span />
  </span>
);

/** Somebody is at work. It stands where the answer will be. */
export const Typing = ({ className = "" }: { className?: string }) => (
  <div className="message assistant">
    <div className={`message-body ${className}`}>
      <Dots />
    </div>
  </div>
);

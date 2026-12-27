/** Pictures in a message. `ChatArea` opens the one that is clicked. */
export const Thumbnails = ({ urls }: { urls: string[] }) => (
  <div className="message-media">
    {urls.map((url, i) => (
      // Their size is fixed, so nothing jumps when one loads late.
      <img
        key={i}
        src={url}
        alt="attachment"
        className="message-media-thumb"
        loading="lazy"
      />
    ))}
  </div>
);

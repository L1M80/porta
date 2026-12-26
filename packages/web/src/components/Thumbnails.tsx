/** Pictures in a message. `ChatArea` opens the one that is clicked. */
export function Thumbnails({ urls }: { urls: string[] }) {
  return (
    <div className="message-media">
      {urls.map((url, i) => (
        <img
          key={i}
          src={url}
          alt="attachment"
          className="message-media-thumb"
        />
      ))}
    </div>
  );
}

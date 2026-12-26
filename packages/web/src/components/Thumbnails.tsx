interface Props {
  urls: string[];
  /**
   * Whether a picture loads only when it comes near the screen. It needs a fixed
   * size for that, or the text around it moves.
   */
  lazy?: boolean;
}

/** Pictures in a message. `ChatArea` opens the one that is clicked. */
export function Thumbnails({ urls, lazy = false }: Props) {
  return (
    <div className="message-media">
      {urls.map((url, i) => (
        <img
          key={i}
          src={url}
          alt="attachment"
          className="message-media-thumb"
          loading={lazy ? "lazy" : undefined}
        />
      ))}
    </div>
  );
}

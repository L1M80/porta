import { useState } from "react";
import { IconCheck, IconCopy } from "../Icons";
import { IconButton } from "./IconButton";

/** How long the button says that it has worked. */
const DONE_MS = 1500;

interface Props {
  text: string;
  label?: string;
  className?: string;
  size?: number;
}

export function CopyButton({
  text,
  label = "Copy",
  className,
  size = 13,
}: Props) {
  const [copied, setCopied] = useState(false);
  const Icon = copied ? IconCheck : IconCopy;
  return (
    <IconButton
      className={className}
      icon={<Icon size={size} />}
      label={label}
      onClick={(event) => {
        // The button can stand in something that opens with a click.
        event.stopPropagation();
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), DONE_MS);
        });
      }}
    />
  );
}

import { useState } from "react";
import { IconCheck, IconCopy } from "../Icons";
import { IconButton } from "./IconButton";

/** How long the button says that it has worked. */
const DONE_MS = 1500;

interface Props {
  text: string;
  label?: string;
  className?: string;
}

export function CopyButton({ text, label = "Copy", className }: Props) {
  const [copied, setCopied] = useState(false);
  const Icon = copied ? IconCheck : IconCopy;
  return (
    <IconButton
      className={`${className ?? ""} ${copied ? "done" : ""}`}
      icon={<Icon size={13} />}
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

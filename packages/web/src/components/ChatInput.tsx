import { useState, useRef, useEffect } from "react";
import { AttachButton, InputArea } from "./InputArea";
import { ModelSelector } from "./ModelSelector";
import type { ImagePicker } from "../hooks/useImagePicker";
import type { MediaAttachment } from "../types";
import { DEFAULT_MODEL } from "../constants";

export type PlannerType = "conversational" | "planning";

interface Props {
  onSend: (
    text: string,
    model: string | null,
    media?: MediaAttachment[],
    plannerType?: PlannerType,
  ) => void;
  onStop: () => void;
  isRunning: boolean;
  disabled?: boolean;
  /** The human can write already, but not send yet. */
  isWaiting?: boolean;
  placeholder?: string;
  draft: string;
  onDraftChange: (text: string) => void;
  picker: ImagePicker;
  /** Default model from client settings; used as initial selection. */
  defaultModel?: string | null;
  /** Gets what the model of the next message is called. */
  onModelNameChange?: (name: string | undefined) => void;
  /** Default planner type from client settings. */
  defaultPlannerType?: PlannerType;
}

const PLANNER_OPTIONS: { value: PlannerType; label: string; desc: string }[] = [
  {
    value: "conversational",
    label: "Fast",
    desc: "Direct, single-step responses",
  },
  { value: "planning", label: "Plan", desc: "Multi-step structured approach" },
];

function PlannerTypeSelector({
  plannerType,
  onSelect,
}: {
  plannerType: PlannerType;
  onSelect: (v: PlannerType) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const activeLabel =
    PLANNER_OPTIONS.find((o) => o.value === plannerType)?.label ?? "Fast";

  return (
    <div className="model-selector" ref={ref}>
      <button
        className="model-selector-btn"
        onClick={() => setOpen((v) => !v)}
        title="Select planner mode"
      >
        <span className="model-selector-label">{activeLabel}</span>
        <span className="model-selector-caret">▾</span>
      </button>
      {open && (
        <div className="model-selector-dropdown">
          {PLANNER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              className={`model-option ${plannerType === opt.value ? "active" : ""}`}
              onClick={() => {
                onSelect(opt.value);
                setOpen(false);
              }}
            >
              <span className="model-option-label">{opt.label}</span>
              <span className="model-option-meta">{opt.desc}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function ChatInput({
  onSend,
  onStop,
  isRunning,
  disabled,
  isWaiting,
  placeholder = "Send a message...",
  draft,
  onDraftChange,
  picker,
  defaultModel,
  onModelNameChange,
  defaultPlannerType,
}: Props) {
  const effectiveDefault = defaultModel ?? DEFAULT_MODEL;
  const [model, setModel] = useState<string | null>(effectiveDefault);

  // Sync model when settings change
  useEffect(() => {
    setModel(effectiveDefault);
  }, [effectiveDefault]);

  const effectivePlanner = defaultPlannerType ?? "conversational";
  const [plannerType, setPlannerType] = useState<PlannerType>(effectivePlanner);

  // Sync planner type when settings change
  useEffect(() => {
    setPlannerType(effectivePlanner);
  }, [effectivePlanner]);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  }, [draft]);

  const inputDisabled = disabled || picker.isPreparing;
  const canSend =
    !inputDisabled &&
    !isWaiting &&
    (draft.trim() !== "" || picker.images.length > 0);

  const handleSubmit = async () => {
    if (!canSend) return;
    const { images } = picker;
    let media: MediaAttachment[] | undefined;
    if (images.length > 0) {
      const prepared = await picker.prepare();
      if (!prepared) return;
      media = prepared.map(({ mimeType, data }) => ({
        mimeType,
        inlineData: data,
      }));
    }
    onSend(draft.trim() || " ", model, media, plannerType);
    onDraftChange("");
    picker.remove(images);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      // On mobile, Enter inserts a newline — send via button only
      if (window.innerWidth <= 480 || inputDisabled) return;
      e.preventDefault();
      void handleSubmit();
    }
  };

  const handleInput = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onDraftChange(e.target.value);
    const el = e.target;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  };

  return (
    <InputArea picker={picker}>
      <div
        className="chat-input-wrap"
        onClick={(e) => {
          // If the user clicks the wrapping container but not a button or input explicitly, focus the textarea.
          // This prevents "dead zones" where the browser doesn't know what to focus, leading to cursor bugs.
          const target = e.target as HTMLElement;
          if (
            target.tagName !== "BUTTON" &&
            target.tagName !== "TEXTAREA" &&
            target.tagName !== "INPUT" &&
            target.closest("button") === null &&
            target.closest(".model-selector") === null
          ) {
            textareaRef.current?.focus();
          }
        }}
      >
        <div className="chat-input-top">
          <textarea
            ref={textareaRef}
            className="chat-input"
            placeholder={placeholder}
            value={draft}
            onChange={handleInput}
            onKeyDown={handleKeyDown}
            rows={1}
            disabled={inputDisabled}
          />
        </div>

        <div className="chat-input-bottom">
          <div className="chat-input-bottom-left">
            <AttachButton picker={picker} disabled={inputDisabled} />
          </div>

          <div className="chat-input-bottom-right">
            <ModelSelector
              selectedModel={model}
              onSelect={setModel}
              onNameChange={onModelNameChange}
            />
            <PlannerTypeSelector
              plannerType={plannerType}
              onSelect={setPlannerType}
            />
            {isRunning && (
              <button
                className="chat-stop-btn"
                onClick={onStop}
                title="Stop generation"
              >
                ■
              </button>
            )}
            <button
              className="chat-send-btn"
              onClick={() => void handleSubmit()}
              disabled={!canSend}
              title={
                picker.isPreparing ? "Processing images..." : "Send (Enter)"
              }
            >
              ↑
            </button>
          </div>
        </div>
      </div>
    </InputArea>
  );
}

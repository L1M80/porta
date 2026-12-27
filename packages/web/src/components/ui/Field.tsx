import type { ComponentProps, ReactNode } from "react";

/** A control of a form, with its name above it. */
export const Field = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <div className="field">
    <span className="field-label">{label}</span>
    {children}
  </div>
);

interface TextFieldProps extends ComponentProps<"input"> {
  /** The name of the field, whether or not the page shows it as well. */
  label: string;
}

export const TextField = ({ label, ...rest }: TextFieldProps) => (
  <input type="text" className="text-field" aria-label={label} {...rest} />
);

interface ChoiceProps extends Omit<ComponentProps<"input">, "onChange"> {
  type: "radio" | "checkbox";
  onChange: () => void;
  children: ReactNode;
}

/** One of several things to choose, or one thing to switch on. */
export const Choice = ({ children, ...rest }: ChoiceProps) => (
  <label className="choice">
    <input {...rest} />
    <span className="choice-text">{children}</span>
  </label>
);

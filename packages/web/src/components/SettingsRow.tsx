import type { ReactNode } from "react";

export const SettingsSection = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className="settings-section">
    <h2 className="settings-section-title">{title}</h2>
    {children}
  </section>
);

interface RowProps {
  label: string;
  description?: ReactNode;
  /** The control. */
  children?: ReactNode;
}

/** One setting: what it is, and the control for it. */
export const SettingsRow = ({ label, description, children }: RowProps) => (
  <div className="settings-row">
    <div className="settings-row-info">
      <span className="settings-row-label">{label}</span>
      {description && <div className="settings-row-desc">{description}</div>}
    </div>
    {children && <div className="settings-row-control">{children}</div>}
  </div>
);

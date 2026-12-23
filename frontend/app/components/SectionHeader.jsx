"use client";

export function SectionHeader({ title, action, className }) {
  return (
    <div className={`section-header ${className || ""}`}>
      <h2>{title}</h2>
      {action && <div className="section-header-action">{action}</div>}
    </div>
  );
}

export default SectionHeader;

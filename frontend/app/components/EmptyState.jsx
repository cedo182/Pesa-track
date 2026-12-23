"use client";

export function EmptyState({ title, description, action, className }) {
  return (
    <div className={`empty-state ${className || ""}`}>
      <p>{title}</p>
      {description && <p>{description}</p>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

export default EmptyState;

"use client";

export function StatCard({ label, value, caption, className, ...props }) {
  return (
    <div className={`stat-card ${className || ""}`} {...props}>
      <p className="stat-label">{label}</p>
      <h2 className="stat-value">{value}</h2>
      {caption && <span className="stat-caption">{caption}</span>}
    </div>
  );
}

export default StatCard;

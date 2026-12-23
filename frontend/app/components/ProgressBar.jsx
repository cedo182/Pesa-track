"use client";

export function ProgressBar({ value, max = 100, className, ...props }) {
  const percentage = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  const isNegative = percentage > 100;
  const isWarning = percentage >= 80 && percentage <= 100;
  return (
    <div
      className={`progress-bar ${className || ""}`}
      {...props}
    >
      <div
        className={`progress-fill${isNegative ? " negative" : ""}${isWarning && !isNegative ? " warning" : ""}`}
        style={{ width: `${percentage}%` }}
      />
    </div>
  );
}

export default ProgressBar;

"use client";

export function Button({ children, className, variant = "primary", ...props }) {
  const variantClass = `btn-${variant}`;
  return (
    <button
      className={`button ${variantClass} ${className || ""}`}
      {...props}
    >
      {children}
    </button>
  );
}

export default Button;

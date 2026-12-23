import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  allowedDevOrigins: ["10.20.14.250"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Proxy API requests to the backend so cookies are same-origin.
  // Frontend (localhost:3000) and backend (localhost:5000) are different
  // origins; without this proxy, HttpOnly cookies cannot be stored/sent
  // across origins via fetch().
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: "http://localhost:5000/api/:path*",
      },
    ];
  },
};

export default nextConfig;

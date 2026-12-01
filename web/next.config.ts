import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Self-contained server bundle for the Docker image (web/Dockerfile).
  output: "standalone",
  // Document uploads (up to 10 MB) go through a server action.
  experimental: { serverActions: { bodySizeLimit: "11mb" } },
  // Keep the dev-tools badge away from the sidebar's profile avatar (bottom-left).
  devIndicators: { position: "bottom-right" },
  images: {
    remotePatterns: [],
  },
};

export default nextConfig;

import type { NextConfig } from "next";

const isGitHubPages = process.env.GITHUB_ACTIONS === "true";

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  images: { unoptimized: true },
  // Dev only: 127.0.0.1 has its own localStorage, so test games there never touch the save on localhost.
  allowedDevOrigins: ["127.0.0.1"],
  ...(isGitHubPages ? { basePath: "/lorgoshock" } : {}),
};

export default nextConfig;

import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    // Vinext examines multipart POSTs before API dispatch. Allow the 15 MB
    // document file plus its form envelope; the upload route keeps its limits.
    serverActions: { bodySizeLimit: "16mb" },
  },
};

export default nextConfig;

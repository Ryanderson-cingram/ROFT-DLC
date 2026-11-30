import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: [
    "@roft/engine",
    "@roft/protocol",
    "@roft/client-core",
    "@roft/design-tokens",
  ],
  allowedDevOrigins: ["127.0.0.1", "192.168.1.149"],
};

export default nextConfig;

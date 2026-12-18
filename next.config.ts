import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@libsql/kysely-libsql"],
};

export default nextConfig;

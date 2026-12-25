import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "export",
  // Every corner of the phone layout holds a control the dev badge would cover.
  // Build and runtime errors still surface without it.
  devIndicators: false,
  distDir: process.env.FIREBASE_BUILD ? ".next-firebase" : ".next",
};

export default nextConfig;

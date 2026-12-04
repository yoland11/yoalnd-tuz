import { isIP } from "node:net";

function onlineAuthorityOrigin(env) {
  const mode = env.AJN_ONLINE_MODE?.trim() || "direct";
  const upstream = env.AJN_ONLINE_UPSTREAM?.trim();
  if (mode === "direct") {
    if (upstream) throw new Error("AJN_ONLINE_UPSTREAM requires AJN_ONLINE_MODE=local-authority");
    return null;
  }
  if (mode !== "local-authority") throw new Error("Invalid AJN_ONLINE_MODE");
  if (env.AJN_RUNTIME_MODE?.trim() === "local") {
    throw new Error("The local runtime must serve AJN directly");
  }
  const invalidUpstream = "AJN_ONLINE_UPSTREAM must be the HTTPS origin of the outbound relay";
  if (!upstream || !/^https:\/\/[^/?#\\]+\/?$/i.test(upstream) || !URL.canParse(upstream)) {
    throw new Error(invalidUpstream);
  }
  const origin = new URL(upstream);
  const host = origin.hostname.replace(/\.$/, "");
  if (origin.username || origin.password || origin.port || !host.includes(".") || isIP(host) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|vercel\.app)$/.test(host)) {
    throw new Error(invalidUpstream);
  }
  const publicBase = env.APP_BASE_URL?.trim();
  if (publicBase && URL.canParse(publicBase) && new URL(publicBase).hostname.replace(/\.$/, "") === host) {
    throw new Error("AJN_ONLINE_UPSTREAM cannot point back to the public website");
  }
  return origin.origin;
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  serverExternalPackages: ["pg"],
  transpilePackages: ["@workspace/api-client-react", "@workspace/api-zod", "@workspace/db"],
  allowedDevOrigins: ["localhost", "127.0.0.1"],
  async rewrites() {
    const origin = onlineAuthorityOrigin(process.env);
    if (!origin) return [];
    return {
      beforeFiles: [{ source: "/:path*", destination: `${origin}/:path*` }],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // Own origin only, and the browser still asks each person. This must cover every page: the app
          // navigates on the client, so a document opened at "/" keeps its policy all the way to /staff.
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(self), payment=()" },
          {
            key: "Content-Security-Policy",
            value: `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; font-src 'self' data:; connect-src 'self' https:; media-src 'self' data: blob: https: http:`,
          },
        ],
      },
      {
        source: "/attendance-kiosk/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
};

export default nextConfig;

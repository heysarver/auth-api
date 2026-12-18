// Session-token refresh is authenticated by the HttpOnly session cookie. In
// shared-NAT deployments, an IP bucket can otherwise lock every browser out.
export const betterAuthRateLimitCustomRules = {
  "/token": false,
} as const;

export function skipsSharedIpRateLimit(path: string, method = "GET"): boolean {
  // Introspection has its own short-window limiter. Counting its continuous
  // service traffic here would exhaust the browser bucket during normal use.
  return path === "/token" || (method === "POST" &&
    (path === "/token/introspect" || path === "/token/introspect/"));
}


// Better Auth's limiter buckets every path per client IP, and its built-in
// /sign-in special rule is far tighter (3 per 10 s). NODE_ENV is "production"
// in every deployed environment, so staging was carrying the production
// bucket (100 requests per 60 s). A full Playwright verifier run sends more
// than 100 /get-session reads per minute from one IP; the web layer turns the
// 429 into an unauthenticated session, and the retry then hits the sign-in
// rule. Key the stricter bucket on the deployment environment instead.
export function betterAuthRateLimitMax(
  env: Record<string, string | undefined> = process.env,
): number {
  const appEnvironment = (env.APP_ENVIRONMENT ?? "").trim().toLowerCase();
  const isProduction =
    appEnvironment !== ""
      ? appEnvironment === "production"
      : env.NODE_ENV === "production";

  return isProduction ? 100 : 1000;
}

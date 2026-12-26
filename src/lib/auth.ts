import { betterAuth } from "better-auth";
import { jwt } from "better-auth/plugins";
import type { GithubProfile as BetterAuthGithubProfile } from "better-auth/social-providers";
import { Pool } from "pg";
import { postgresPoolMaximum } from "./database-config.js";
import { sendVerificationEmail, sendPasswordResetEmail } from "./email.js";
import { resolveGoogleRedirectURI } from "./oauth-config.js";
import { redis } from "./redis.js";
 import { betterAuthRateLimitCustomRules, betterAuthRateLimitMax } from "./rate-limit-policy.js";
 import { createDisabledUserSessionGuard } from "./session-security.js";
 import { buildAdvancedCookieOptions } from "./cookie-config.js";
import { applyMarketKitOAuthExtension } from "./marketkit-oauth-provider.js";
 import { matchingVerifiedEmailAccountLinking } from "./account-linking-config.js";
 import { mapGoogleProfile, type GoogleProfile } from "./google-oauth-profile.js";
 import { fetchTimeoutOptions } from "./http-timeout.js";
 import { isEmailVerificationRequired } from "./email-verification-policy.js";

// OAuth profile types for type-safe access.
// better-auth >= 1.7 types `getUserInfo().data` with the provider's own profile
// shape (which carries the numeric `id`); import it rather than re-declaring a
// narrower local interface.
import type { GithubProfile as GitHubProfile } from "@better-auth/core/social-providers";

interface GitHubEmail {
  email: string;
  primary: boolean;
  verified: boolean;
  visibility: string | null;
}

// Initialize PostgreSQL connection pool from DATABASE_URL
// Format: postgresql://user:password@host:port/database?schema=auth
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL environment variable is required');
}

// Fail-fast: a short or missing signing secret weakens all session/JWT signing.
// Require at least 32 characters before the auth server starts serving requests.
const betterAuthSecret = process.env.BETTER_AUTH_SECRET;
if (!betterAuthSecret || betterAuthSecret.length < 32) {
  throw new Error(
    'BETTER_AUTH_SECRET must be set to a string of at least 32 characters ' +
      '(got a missing or too-short value). Refusing to start: weak signing secret.',
  );
}

export const pool = new Pool({
  connectionString: databaseUrl,
  max: postgresPoolMaximum(process.env.POSTGRES_POOL_MAX, process.env.NODE_ENV),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
  // CRITICAL: Set search_path for Better Auth to find tables in auth schema
  // Better Auth's databaseSchema config doesn't work with Kysely+PostgreSQL
  // See: https://github.com/better-auth/better-auth/blob/canary/docs/content/docs/adapters/postgresql.mdx
  options: "-c search_path=auth",
});

// Add error handling to catch silent database errors
pool.on("error", (err) => {
  console.error("❌ PostgreSQL Pool Error:", err.message);
});

pool.on("connect", (client) => {
  console.log("📦 PostgreSQL client connected");
  client.on("error", (err) => {
    console.error("❌ PostgreSQL Client Error:", err.message);
  });
});

function buildWebhookHeaders(): Record<string, string> {
  const webhookSecret = process.env.AUTH_WEBHOOK_SECRET || process.env.WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error("AUTH_WEBHOOK_SECRET or WEBHOOK_SECRET is required for webhook delivery");
  }

  return {
    'Content-Type': 'application/json',
    'x-webhook-secret': webhookSecret,
  };
}

export const auth = betterAuth({
  database: pool,

  // NOTE: Schema is set via search_path in pool options (line 46)
  // Do NOT use databaseSchema here - it doesn't work with Kysely+PostgreSQL
  // See: https://github.com/better-auth/better-auth/blob/canary/docs/content/docs/adapters/postgresql.mdx

  // Base URL configuration (subdomain routing)
  baseURL: process.env.BETTER_AUTH_URL || "http://localhost:3002",

  // CRITICAL: Set basePath to "/" for subdomain routing
  // Default is "/api/auth" which breaks subdomain architecture
  basePath: "/",

  // Secret for signing tokens (validated above: must be >= 32 chars)
  secret: betterAuthSecret,

  // Secondary storage using ValKey/Redis for session data
  // better-auth 1.7 requires the two atomic operations below. The read-then-
  // delete and read-then-update fallbacks were removed, so without them token
  // consumption and distributed rate limiting silently stop being atomic.
  secondaryStorage: {
    get: async (key) => {
      return await redis.get(key);
    },
    set: async (key, value, ttl) => {
      if (ttl) {
        await redis.set(key, value, "EX", ttl);
      } else {
        await redis.set(key, value);
      }
    },
    delete: async (key) => {
      await redis.del(key);
    },
    // GETDEL is a single round trip, so a verification token cannot be read
    // twice by two concurrent requests.
    getAndDelete: async (key) => {
      return await redis.getdel(key);
    },
    // The TTL is applied only when the counter is created, so a hot key cannot
    // extend its own window by being incremented. INCR and EXPIRE run in one
    // script so a crash between them cannot leave a counter that never expires.
    increment: async (key, ttl) => {
      const value = await redis.eval(
        "local v = redis.call('INCR', KEYS[1]) " +
          "if v == 1 and tonumber(ARGV[1]) > 0 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end " +
          "return v",
        1,
        key,
        String(ttl),
      );
      return Number(value);
    },
  },

  // Plugins
  //
  // OPT-IN OAuth-provider extension (DEFAULT OFF). When MARKETKIT_OAUTH_ENABLED
  // is not exactly "true" the extender returns this exact array unchanged, so
  // the shared service keeps its pinned jwt-only behaviour for every existing
  // consumer. When ON, all clients/scopes/resources/redirects come explicitly
  // from MARKETKIT_OAUTH_* env and the REAL oauthProvider() plugin is composed
  // (see docs/MARKETKIT_OAUTH_PROVIDER.md). The compatibility gate reads the
  // installed provider version from the plugin runtime itself — never an env var.
  plugins: applyMarketKitOAuthExtension(
    [
      jwt({
        jwks: {
          modelName: "jwks", // Explicitly set the model name
          keyPairConfig: {
            alg: "RS256", // Use RS256 for better compatibility with python-jose
          },
        },
        jwt: {
          issuer: process.env.BETTER_AUTH_URL || "http://localhost:3002",
          audience: process.env.JWT_AUDIENCE || process.env.BETTER_AUTH_URL || "http://localhost:3002",
          expirationTime: "24h",
          // Bind every bearer JWT to its durable Better Auth session revision.
          // definePayload replaces the default user payload, so the claims
          // core-api reads (email for the invite email restriction, and
          // emailVerified/name for user info) must be carried explicitly.
          definePayload: ({ user, session }) => ({
            jti: session.id,
            email: user.email,
            emailVerified: user.emailVerified,
            name: user.name,
          }),
        },
      }),
    ],
    process.env,
  ),

  // Email/password authentication
  // M9: unverified emails must not sign in. Default ON (fail-safe) so a
  // misconfigured deploy cannot silently allow unverified sign-ins.
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: isEmailVerificationRequired(),
    revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url, token }) => {
      await sendPasswordResetEmail(user.email, url, token);
    },
  },

  // Email verification configuration
  emailVerification: {
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url, token }) => {
      // The URL already contains callbackURL if client provided it during sign-up
      await sendVerificationEmail(user.email, url, token);
    },
    async afterEmailVerification(user) {
      console.log(`✅ Email verified for user: ${user.email}`);
      // User will be auto-signed in and redirected to callbackURL (if provided by client)

      // Optional: Call webhook after verification (configurable via WELCOME_EMAIL_WEBHOOK_URL)
      const webhookUrl = process.env.WELCOME_EMAIL_WEBHOOK_URL;
      if (webhookUrl) {
        try {
          const response = await fetch(webhookUrl, fetchTimeoutOptions({
            method: 'POST',
            headers: buildWebhookHeaders(),
            body: JSON.stringify({
              event: 'user.email_verified',
              user: {
                id: user.id,
                email: user.email,
                name: user.name,
                emailVerified: user.emailVerified,
              },
              timestamp: new Date().toISOString(),
            }),
          }));
          if (!response.ok) {
            console.error(`❌ Webhook failed: ${response.status} ${response.statusText}`);
          } else {
            console.log(`✅ Webhook called: ${webhookUrl}`);
          }
        } catch (error) {
          console.error(`❌ Webhook error:`, error);
        }
      }
    },
  },

  // Social providers - only enabled when credentials are configured
  // This prevents runtime errors when OAuth is not set up
  socialProviders: {
    ...(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && {
      google: {
        clientId: process.env.GOOGLE_CLIENT_ID,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET,
        redirectURI: resolveGoogleRedirectURI(),
        // Custom getUserInfo to properly map Google's email_verified claim
        getUserInfo: async (token) => {
          const response = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", fetchTimeoutOptions({
            headers: {
              Authorization: `Bearer ${token.accessToken}`,
            },
          }));
          const profile = await response.json() as GoogleProfile;
          return mapGoogleProfile(profile);
        },
      },
    }),
    ...(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET && {
      github: {
        clientId: process.env.GITHUB_CLIENT_ID,
        clientSecret: process.env.GITHUB_CLIENT_SECRET,
        // Explicitly request user:email scope to access /user/emails endpoint
        // Required when users have private emails set on GitHub
        scope: ["user:email"],
        // Custom getUserInfo to set emailVerified for GitHub OAuth
        // Handles case where /user endpoint returns null email (private email setting)
        getUserInfo: async (token) => {
          const headers = {
            Authorization: `Bearer ${token.accessToken}`,
            Accept: "application/vnd.github+json",
          };

          // Fetch user profile
          console.log("🔍 GitHub OAuth: Fetching user profile...");
          const response = await fetch("https://api.github.com/user", fetchTimeoutOptions({ headers }));
          const profile = await response.json() as GitHubProfile;
          console.log("🔍 GitHub OAuth: Profile fetched, email:", profile.email ? "present" : "null");

          let email = profile.email;
          let emailVerified = true;

          // If email is null (user has private email), fetch from /user/emails endpoint
          if (!email) {
            console.log("🔍 GitHub OAuth: Email is null, fetching from /user/emails...");
            try {
              const emailsResponse = await fetch("https://api.github.com/user/emails", fetchTimeoutOptions({ headers }));
              console.log("🔍 GitHub OAuth: /user/emails response status:", emailsResponse.status);

              if (emailsResponse.ok) {
                const emails = await emailsResponse.json() as GitHubEmail[];
                console.log("🔍 GitHub OAuth: Found", emails.length, "emails");

                // Find the primary verified email
                const primaryEmail = emails.find(e => e.primary && e.verified);
                if (primaryEmail) {
                  email = primaryEmail.email;
                  emailVerified = primaryEmail.verified;
                  console.log("🔍 GitHub OAuth: Using primary verified email");
                } else {
                  // Fallback: find any verified email
                  const verifiedEmail = emails.find(e => e.verified);
                  if (verifiedEmail) {
                    email = verifiedEmail.email;
                    emailVerified = verifiedEmail.verified;
                    console.log("🔍 GitHub OAuth: Using fallback verified email");
                  } else {
                    // Last resort: use any email
                    const anyEmail = emails[0];
                    if (anyEmail) {
                      email = anyEmail.email;
                      emailVerified = anyEmail.verified;
                      console.log("🔍 GitHub OAuth: Using first available email (unverified)");
                    }
                  }
                }
              } else {
                console.error("🔍 GitHub OAuth: /user/emails failed:", emailsResponse.status, await emailsResponse.text());
              }
            } catch (error) {
              console.error("🔍 GitHub OAuth: Failed to fetch user emails:", error);
            }
          }

          // If we still don't have an email, throw an error
          if (!email) {
            console.error("🔍 GitHub OAuth: FATAL - Could not obtain email from GitHub");
            throw new Error("Could not obtain email from GitHub. Please ensure your GitHub account has a verified email address.");
          }

          console.log("✅ GitHub OAuth: Successfully obtained email, emailVerified:", emailVerified);

          // better-auth 1.7 derives the account key from `accountSubject`,
          // which for GitHub reads `profile.id` from this `data` payload. The
          // `user.id` field left the OAuth2UserInfo contract in 1.7, so it is
          // not returned; identity comes from `data`.
          //
          // The cast is deliberate: better-auth types `data` as its full
          // GithubProfile, which declares ~35 fields of the REST payload. This
          // module reads a handful and passes the parsed body through
          // untouched. The one field better-auth reads from `data` is `id`,
          // which the API always returns.
          return {
            user: {
              name: profile.name || profile.login,
              email: email,
              image: profile.avatar_url,
              emailVerified: emailVerified,
            },
            data: profile as unknown as BetterAuthGithubProfile,
          };
        },
      },
    }),
  },

  // Session configuration with plural table name
  session: {
    modelName: "sessions",
    // PostgreSQL is the durable revocation authority; Redis remains secondary storage.
    storeSessionInDatabase: true,
    expiresIn: Number(process.env.SESSION_EXPIRES_IN) || 86400, // 24 hours
    updateAge: Number(process.env.SESSION_UPDATE_AGE) || 3600, // 1 hour
    cookieCache: {
      enabled: true,
      maxAge: 300, // 5 minutes
    },
  },

  // User configuration with plural table names per CODE_GUIDE.md
  user: {
    modelName: "users",
    // Account deletion. Better Auth refuses POST /delete-user unless this is
    // enabled, which is what App Store review 5.1.1(v) requires of any app that
    // lets a user create an account. The endpoint still demands a valid session,
    // and the caller may confirm with the account password. Deleting the user row
    // cascades to its accounts, sessions and verifications.
    deleteUser: {
      enabled: true,
    },
    additionalFields: {
      organizationId: {
        type: "string",
        required: false,
      },
      disabled: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
        returned: false,
      },
    },
  },

  // Table name configuration - use plural for all tables
  account: {
    modelName: "accounts",
    accountLinking: matchingVerifiedEmailAccountLinking,
  },

  verification: {
    modelName: "verifications",
  },

  // Advanced configuration
  advanced: buildAdvancedCookieOptions(process.env),

  // Rate limiting
  // Environment-specific limits: dev/staging more lenient, production stricter
  rateLimit: {
    enabled: true,
    window: 60, // seconds
    max: betterAuthRateLimitMax(), // requests per 60 s window
    customRules: betterAuthRateLimitCustomRules,
  },

  // Trusted origins for CORS
  // CORS_ORIGINS takes precedence (comma-separated), falls back to FRONTEND_URL + API_URL
  trustedOrigins: process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(",").map((s: string) => s.trim())
    : [
        process.env.FRONTEND_URL || "http://localhost:5173",
        process.env.API_URL || "http://localhost:3001",
      ],

  // Database hooks for lifecycle events
  // Used to send welcome email for OAuth users who are already verified
  databaseHooks: {
    user: {
      create: {
        after: async (user) => {
          const webhookUrl = process.env.WELCOME_EMAIL_WEBHOOK_URL;
          if (webhookUrl) {
            try {
              const event = user.emailVerified ? 'user.social_signup' : 'user.created';
              console.log(`🔔 Firing webhook for new user: ${user.email} (${event})`);
              const response = await fetch(webhookUrl, fetchTimeoutOptions({
                method: 'POST',
                headers: buildWebhookHeaders(),
                body: JSON.stringify({
                  event,
                  user: {
                    id: user.id,
                    email: user.email,
                    name: user.name,
                    emailVerified: user.emailVerified,
                  },
                  timestamp: new Date().toISOString(),
                }),
              }));
              if (!response.ok) {
                console.error(`❌ Webhook failed: ${response.status} ${response.statusText}`);
              } else {
                console.log(`✅ Webhook called: ${webhookUrl}`);
              }
            } catch (error) {
              console.error('❌ Webhook error:', error);
            }
          }
        },
      },
    },
    session: {
      create: {
        before: createDisabledUserSessionGuard(pool),
      },
    },
  },
});

// Export types for TypeScript
export type Session = typeof auth.$Infer.Session;

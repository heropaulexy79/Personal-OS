import { NextResponse } from "next/server";
import type { DecodedIdToken } from "firebase-admin/auth";
import { getAdminAuth, isFirebaseAdminConfigured } from "@/server/firebase-admin";
import {
  checkRateLimit,
  extractClientIp,
  type RateLimitConfig,
} from "@/server/rate-limit";

if (typeof window !== "undefined") {
  throw new Error("src/server/auth/verify-user.ts must never be imported in browser code.");
}

export interface VerifiedUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  tokenIssuedAt?: number;
  tokenExpiresAt?: number;
}

export type VerifyUserResult =
  | { ok: true; user: VerifiedUser }
  | {
      ok: false;
      status: 401 | 503;
      code:
        | "missing_token"
        | "malformed_authorization_header"
        | "invalid_token"
        | "expired_token"
        | "revoked_token"
        | "auth_not_configured";
      message: string;
    };

export type TokenVerifier = (token: string) => Promise<DecodedIdToken>;

function extractBearerToken(
  req: Request
): { ok: true; token: string } | { ok: false; code: "missing_token" | "malformed_authorization_header"; message: string } {
  const header = req.headers.get("authorization");
  if (!header || !header.trim()) {
    return {
      ok: false,
      code: "missing_token",
      message: "Missing Authorization header. Provide a valid Firebase ID token.",
    };
  }

  const parts = header.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== "bearer" || !parts[1]) {
    return {
      ok: false,
      code: "malformed_authorization_header",
      message: "Authorization header must use the format: Bearer <token>.",
    };
  }

  return { ok: true, token: parts[1] };
}

export async function verifyUserRequest(
  req: Request,
  options?: { verifier?: TokenVerifier; checkRevoked?: boolean }
): Promise<VerifyUserResult> {
  const extracted = extractBearerToken(req);
  if (!extracted.ok) {
    return {
      ok: false,
      status: 401,
      code: extracted.code,
      message: extracted.message,
    };
  }

  let verifyFn: TokenVerifier;
  if (options?.verifier) {
    verifyFn = options.verifier;
  } else {
    if (!isFirebaseAdminConfigured()) {
      return {
        ok: false,
        status: 503,
        code: "auth_not_configured",
        message: "Server authentication is not configured. Check Firebase Admin environment variables.",
      };
    }
    const adminAuth = getAdminAuth();
    const checkRevoked = options?.checkRevoked ?? true;
    verifyFn = (t) => adminAuth.verifyIdToken(t, checkRevoked);
  }

  try {
    const decoded = await verifyFn(extracted.token);
    if (!decoded?.uid) {
      return {
        ok: false,
        status: 401,
        code: "invalid_token",
        message: "Verified token did not contain a valid user identity.",
      };
    }

    return {
      ok: true,
      user: {
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: decoded.email_verified,
        tokenIssuedAt: decoded.iat,
        tokenExpiresAt: decoded.exp,
      },
    };
  } catch (err: unknown) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : "";

    if (code === "auth/id-token-expired") {
      return {
        ok: false,
        status: 401,
        code: "expired_token",
        message: "Your session token has expired. Please refresh your sign-in session.",
      };
    }
    if (code === "auth/id-token-revoked") {
      return {
        ok: false,
        status: 401,
        code: "revoked_token",
        message: "Your session token has been revoked. Please sign in again.",
      };
    }
    return {
      ok: false,
      status: 401,
      code: "invalid_token",
      message: "Invalid Firebase authentication token.",
    };
  }
}

export function unauthorizedResponse(
  result: Extract<VerifyUserResult, { ok: false }>
): NextResponse {
  return NextResponse.json(
    {
      error: result.message,
      code: result.code,
    },
    {
      status: result.status,
      headers: {
        "Cache-Control": "no-store",
        ...(result.status === 401 ? { "WWW-Authenticate": 'Bearer realm="personal-os"' } : {}),
      },
    }
  );
}

export interface AIAuthContext {
  ok: true;
  isDemo: boolean;
  uid: string | null;
  /** Live Groq calls are strictly restricted to verified Firebase users. Demo Mode is always mock-only. */
  allowLiveGroq: boolean;
}

export type AIAuthResult = AIAuthContext | { ok: false; response: NextResponse };

const DEFAULT_AUTH_AI_LIMIT: RateLimitConfig = {
  maxRequests: 30,
  windowMs: 60_000, // 30 requests / minute per authenticated user
};

const DEFAULT_DEMO_AI_LIMIT: RateLimitConfig = {
  maxRequests: 15,
  windowMs: 60_000, // 15 mock-only requests / minute per IP
};

/**
 * Authenticates requests to `/api/ai/*` endpoints.
 * - Authenticated Firebase users receive verified UID, per-user rate limit, and live Groq access.
 * - Explicit Demo Mode (`X-Demo-Mode: true` without Bearer token) receives a strict mock-only,
 *   IP-rate-limited context with `allowLiveGroq: false` (never consumes Groq quota or touches user data).
 * - Unauthenticated non-demo callers are rejected with 401 Unauthorized.
 */
export async function authenticateAIRequest(
  req: Request,
  bucket: string,
  options?: {
    verifier?: TokenVerifier;
    authRateLimit?: RateLimitConfig;
    demoRateLimit?: RateLimitConfig;
  }
): Promise<AIAuthResult> {
  const hasAuthHeader = Boolean(req.headers.get("authorization")?.trim());
  const isDemoHeader = req.headers.get("x-demo-mode")?.trim().toLowerCase() === "true";

  // Explicit Demo Mode (no Authorization header) -> mock-only + IP rate-limited
  if (!hasAuthHeader && isDemoHeader) {
    const ip = extractClientIp(req);
    const rl = checkRateLimit(
      `ai:demo:${bucket}:${ip}`,
      options?.demoRateLimit || DEFAULT_DEMO_AI_LIMIT
    );
    if (!rl.allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: "Demo rate limit exceeded. Please wait a moment before trying again.",
            code: "rate_limited",
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(rl.retryAfterSeconds),
              "Cache-Control": "no-store",
            },
          }
        ),
      };
    }

    return {
      ok: true,
      isDemo: true,
      uid: null,
      allowLiveGroq: false,
    };
  }

  // Authenticated user path
  const verified = await verifyUserRequest(req, { verifier: options?.verifier });
  if (!verified.ok) {
    return { ok: false, response: unauthorizedResponse(verified) };
  }

  const rl = checkRateLimit(
    `ai:user:${bucket}:${verified.user.uid}`,
    options?.authRateLimit || DEFAULT_AUTH_AI_LIMIT
  );
  if (!rl.allowed) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: "Too many AI requests. Please wait before sending another request.",
          code: "rate_limited",
        },
        {
          status: 429,
          headers: {
            "Retry-After": String(rl.retryAfterSeconds),
            "Cache-Control": "no-store",
          },
        }
      ),
    };
  }

  return {
    ok: true,
    isDemo: false,
    uid: verified.user.uid,
    allowLiveGroq: true,
  };
}


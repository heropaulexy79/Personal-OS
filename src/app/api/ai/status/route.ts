import { NextResponse } from "next/server";
import { DEFAULT_GROQ_MODEL, GROQ_AVAILABLE_MODELS, isGroqConfigured } from "@/lib/groq";
import { authenticateAIRequest } from "@/server/auth/verify-user";

export async function GET(req: Request) {
  const authResult = await authenticateAIRequest(req, "status", {
    authRateLimit: { maxRequests: 60, windowMs: 60_000 },
    demoRateLimit: { maxRequests: 30, windowMs: 60_000 },
  });
  if (!authResult.ok) return authResult.response;

  return NextResponse.json({
    provider: "groq",
    configured: authResult.allowLiveGroq && isGroqConfigured(),
    demoMode: authResult.isDemo,
    defaultModel: DEFAULT_GROQ_MODEL,
    models: GROQ_AVAILABLE_MODELS,
  });
}

"use client";

import { auth } from "@/lib/firebase";

const DEMO_MODE_FLAG = "personal_os_demo_mode_active";

function isDemoActiveInBrowser(): boolean {
  if (typeof window === "undefined") return false;
  return localStorage.getItem(DEMO_MODE_FLAG) === "true";
}

async function buildAuthHeaders(
  existing?: HeadersInit,
  forceRefreshToken = false
): Promise<Headers> {
  const headers = new Headers(existing);
  const currentUser = auth?.currentUser;

  if (currentUser) {
    const token = await currentUser.getIdToken(forceRefreshToken);
    headers.set("Authorization", `Bearer ${token}`);
    headers.delete("X-Demo-Mode");
  } else if (isDemoActiveInBrowser()) {
    headers.set("X-Demo-Mode", "true");
    headers.delete("Authorization");
  }

  return headers;
}

/**
 * Authenticated fetch wrapper for internal `/api/ai/*` endpoints.
 * - Attaches the current Firebase ID token when signed in.
 * - Automatically retries once with a force-refreshed token if the server returns 401 (expired token).
 * - Attaches `X-Demo-Mode: true` when running in isolated Demo Mode (mock-only fallback on server).
 */
export async function authFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const headers = await buildAuthHeaders(init.headers, false);
  const res = await fetch(input, { ...init, headers });

  if (res.status === 401 && auth?.currentUser) {
    const refreshedHeaders = await buildAuthHeaders(init.headers, true);
    return fetch(input, { ...init, headers: refreshedHeaders });
  }

  return res;
}


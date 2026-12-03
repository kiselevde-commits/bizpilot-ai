import NextAuth from "next-auth";
import { NextResponse } from "next/server";
import { authConfig } from "@/auth.config";
import { jsonError } from "@/lib/api/envelope";

const { auth } = NextAuth(authConfig);

export default auth((request) => {
  if (request.auth?.user) {
    return NextResponse.next();
  }

  if (request.nextUrl.pathname.startsWith("/api")) {
    return jsonError("UNAUTHORIZED", "Authentication required", 401);
  }

  const loginUrl = new URL("/login", request.nextUrl.origin);
  loginUrl.searchParams.set("callbackUrl", `${request.nextUrl.pathname}${request.nextUrl.search}`);

  return NextResponse.redirect(loginUrl);
});

export const config = {
  // `.*\\..*` (escaped dot) skips files with extensions such as /favicon.ico,
  // while application routes like /dashboard still require a session.
  // `api/test-only` is the test-only hook surface: its routes attest
  // `NODE_ENV=test` themselves and answer 404 everywhere else, so they are not
  // session-gated and can run before any login.
  matcher: [
    "/((?!api/test-only|api/auth|api/webhooks|api/ai/health|_next/static|_next/image|favicon.ico|login|.*\\..*).*)",
  ],
};

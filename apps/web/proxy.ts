import { NextResponse, type NextRequest } from "next/server";

/**
 * "/" is the public landing page (Ruling 48). Someone with a session cookie goes straight to Now instead;
 * if the cookie is stale, /now sends them on to /login. Only "/" runs this, so the page stays static.
 */
export function proxy(request: NextRequest) {
  if (request.cookies.has("jade_session")) return NextResponse.redirect(new URL("/now", request.url));
  return NextResponse.next();
}

export const config = { matcher: "/" };

import SignInPage from "@/components/layout/SignInPage";
import { safeNextPath } from "@/lib/server/http";
import { googleConfigured } from "@/lib/server/auth/google-oauth";

// searchParams (the `next` return path) is read at request time; this page is tiny and rarely hit, so blocking on the
// server is simpler than a Suspense boundary just to satisfy Cache Components' instant-navigation prerendering.
export const instant = false;

export default async function SignIn({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const google = googleConfigured();
  if (!google && process.env.NODE_ENV !== "production") {
    console.warn("[sign-in] Continue with Google is hidden: GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET is not set.");
  }
  return <SignInPage next={safeNextPath(next)} google={google} />;
}

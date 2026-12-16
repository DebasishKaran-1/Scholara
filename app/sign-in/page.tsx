import SignInPage from "@/components/layout/SignInPage";
import { safeNextPath } from "@/lib/server/http";

// searchParams (the `next` return path) is read at request time; this page is tiny and rarely hit, so blocking on the
// server is simpler than a Suspense boundary just to satisfy Cache Components' instant-navigation prerendering.
export const instant = false;

export default async function SignIn({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return <SignInPage next={safeNextPath(next)} />;
}

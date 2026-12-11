import { handleSignIn } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleSignIn(request);

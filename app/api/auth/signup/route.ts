import { handleSignUp } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleSignUp(request);

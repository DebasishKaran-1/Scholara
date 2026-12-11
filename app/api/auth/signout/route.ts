import { handleSignOut } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleSignOut(request);

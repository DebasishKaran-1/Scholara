import { handleSignOutAll } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleSignOutAll(request);

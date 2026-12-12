import { handleGoogleStart } from "@/lib/server/routes/auth-google";

export const GET = (request: Request) => handleGoogleStart(request);

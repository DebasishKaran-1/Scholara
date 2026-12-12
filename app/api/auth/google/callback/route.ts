import { handleGoogleCallback } from "@/lib/server/routes/auth-google";

export const GET = (request: Request) => handleGoogleCallback(request);

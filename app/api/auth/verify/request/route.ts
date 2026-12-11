import { handleVerifyRequest } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleVerifyRequest(request);

import { handleResetRequest } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleResetRequest(request);

import { handleResetConfirm } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleResetConfirm(request);

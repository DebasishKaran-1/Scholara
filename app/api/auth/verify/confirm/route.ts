import { handleVerifyConfirm } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleVerifyConfirm(request);

import { handleOtpSend } from "@/lib/server/routes/auth-otp";

export const POST = (request: Request) => handleOtpSend(request);

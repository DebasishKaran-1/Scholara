import { handleOtpVerify } from "@/lib/server/routes/auth-otp";

export const POST = (request: Request) => handleOtpVerify(request);

import { handleDeleteAccount } from "@/lib/server/routes/auth";

export const POST = (request: Request) => handleDeleteAccount(request);

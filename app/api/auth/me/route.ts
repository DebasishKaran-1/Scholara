import { handleMe } from "@/lib/server/routes/auth";

export const GET = (request: Request) => handleMe(request);

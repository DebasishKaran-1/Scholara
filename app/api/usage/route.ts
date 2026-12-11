import { handleUsage } from "@/lib/server/routes/usage";

export const GET = (request: Request) => handleUsage(request);

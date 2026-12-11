import { handleCounts } from "@/lib/server/routes/data";

export const GET = (request: Request) => handleCounts(request);

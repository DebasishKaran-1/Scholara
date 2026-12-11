import { handlePush } from "@/lib/server/routes/data";

export const POST = (request: Request) => handlePush(request);

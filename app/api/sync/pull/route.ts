import { handlePull } from "@/lib/server/routes/data";

export const GET = (request: Request) => handlePull(request);

import { handleExport } from "@/lib/server/routes/data";

export const GET = (request: Request) => handleExport(request);

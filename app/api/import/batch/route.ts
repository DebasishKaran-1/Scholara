import { handleImport } from "@/lib/server/routes/data";

export const POST = (request: Request) => handleImport(request);

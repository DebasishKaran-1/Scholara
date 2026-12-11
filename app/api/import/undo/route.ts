import { handleUndoImport } from "@/lib/server/routes/data";

export const POST = (request: Request) => handleUndoImport(request);

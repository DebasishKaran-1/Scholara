import { handleListFiles } from "@/lib/server/routes/files";

export const GET = (request: Request) => handleListFiles(request);

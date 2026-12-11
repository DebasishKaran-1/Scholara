import { handleDownloadUrl } from "@/lib/server/routes/files";

type Ctx = { params: Promise<{ id: string }> };
export const GET = async (request: Request, { params }: Ctx) => handleDownloadUrl(request, (await params).id);

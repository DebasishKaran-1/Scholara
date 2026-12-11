import { handleCompleteUpload } from "@/lib/server/routes/files";

type Ctx = { params: Promise<{ id: string }> };
export const POST = async (request: Request, { params }: Ctx) => handleCompleteUpload(request, (await params).id);

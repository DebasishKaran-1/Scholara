import { handleAppendMessage } from "@/lib/server/routes/conversations";

type Ctx = { params: Promise<{ id: string }> };
export const POST = async (request: Request, { params }: Ctx) => handleAppendMessage(request, (await params).id);

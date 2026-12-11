import { handleDeleteFile, handleGetFile, handlePutFile } from "@/lib/server/routes/files";

type Ctx = { params: Promise<{ id: string }> };
export const GET = async (request: Request, { params }: Ctx) => handleGetFile(request, (await params).id);
export const PUT = async (request: Request, { params }: Ctx) => handlePutFile(request, (await params).id);
export const DELETE = async (request: Request, { params }: Ctx) => handleDeleteFile(request, (await params).id);

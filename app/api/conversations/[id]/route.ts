import { handleCreateConversation, handleDeleteConversation, handleGetConversation, handleRenameConversation } from "@/lib/server/routes/conversations";

type Ctx = { params: Promise<{ id: string }> };
export const GET = async (request: Request, { params }: Ctx) => handleGetConversation(request, (await params).id);
export const PUT = async (request: Request, { params }: Ctx) => handleCreateConversation(request, (await params).id);
export const PATCH = async (request: Request, { params }: Ctx) => handleRenameConversation(request, (await params).id);
export const DELETE = async (request: Request, { params }: Ctx) => handleDeleteConversation(request, (await params).id);

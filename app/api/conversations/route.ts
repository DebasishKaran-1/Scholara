import { handleListConversations } from "@/lib/server/routes/conversations";

export const GET = (request: Request) => handleListConversations(request);

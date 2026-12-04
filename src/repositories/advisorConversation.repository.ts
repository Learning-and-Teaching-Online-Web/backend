import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma';

export interface SaveAdvisorTurnInput {
  userId: string;
  sessionId: string;
  userMessage: string;
  assistantMessage: string;
  modelUsed: string | null;
  metadata: Prisma.InputJsonValue;
}

export interface AdvisorHistoryRow {
  role: string;
  message: string;
  timestamp: Date;
  metadata: Prisma.JsonValue | null;
}

export const advisorConversationRepository = {
  /** Lưu 1 lượt hỏi–đáp thành 2 dòng (user rồi assistant), cùng session_id. */
  async saveTurn(input: SaveAdvisorTurnInput): Promise<void> {
    const now = Date.now();
    await prisma.aIConversation.createMany({
      data: [
        {
          user_id: input.userId,
          role: 'user',
          message: input.userMessage,
          session_id: input.sessionId,
          timestamp: new Date(now)
        },
        {
          user_id: input.userId,
          role: 'assistant',
          message: input.assistantMessage,
          model_used: input.modelUsed,
          session_id: input.sessionId,
          metadata: input.metadata,
          // lệch 1ms để luôn đọc ra đúng thứ tự hỏi ➜ đáp
          timestamp: new Date(now + 1)
        }
      ]
    });
  },

  /** Chỉ trả hội thoại của chính người dùng; session của người khác ➜ rỗng. */
  async listBySession(userId: string, sessionId: string, limit = 100): Promise<AdvisorHistoryRow[]> {
    return prisma.aIConversation.findMany({
      where: { user_id: userId, session_id: sessionId },
      orderBy: { timestamp: 'asc' },
      take: limit,
      select: { role: true, message: true, timestamp: true, metadata: true }
    });
  }
};

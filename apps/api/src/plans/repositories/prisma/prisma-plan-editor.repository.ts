import type { PrismaClientSource } from '../../../places/repositories/prisma-client.js';
import type { NewPlanEditor, PlanEditor } from '../../domain/plan-editor.js';
import type { PlanEditorRepository } from '../plan-editor.repository.js';

function toPlanEditor(row: {
  planId: string;
  userId: string;
  createdAt: Date;
}): PlanEditor {
  return {
    planId: row.planId,
    userId: row.userId,
    createdAt: row.createdAt,
  };
}

/**
 * Explicit per-plan editor grants in PostgreSQL.
 *
 * The plan/user pair is the primary key, so a repeated grant is idempotent
 * and one member cannot receive two grants for the same draft. Membership is
 * never copied here: the service re-reads it from the group store on every
 * read and write.
 */
export class PrismaPlanEditorRepository implements PlanEditorRepository {
  constructor(private readonly clientSource: PrismaClientSource) {}

  async create(editor: NewPlanEditor): Promise<PlanEditor | null> {
    const plan = await this.clientSource().plan.findUnique({
      where: { id: editor.planId },
      select: { id: true },
    });

    if (plan === null) {
      return null;
    }

    try {
      const row = await this.clientSource().planEditor.create({
        data: {
          planId: editor.planId,
          userId: editor.userId,
          ...(editor.createdAt ? { createdAt: editor.createdAt } : {}),
        },
      });

      return toPlanEditor(row);
    } catch (error) {
      // A repeated grant is the same fact, not a new one. Any other failure
      // (including a missing user) is not silently treated as an idempotent hit.
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'P2002'
      ) {
        return this.findByPlanAndUser(editor.planId, editor.userId);
      }

      throw error;
    }
  }

  async findByPlanAndUser(
    planId: string,
    userId: string,
  ): Promise<PlanEditor | null> {
    const row = await this.clientSource().planEditor.findUnique({
      where: { planId_userId: { planId, userId } },
    });

    return row ? toPlanEditor(row) : null;
  }

  async findByPlanId(planId: string): Promise<PlanEditor[]> {
    const rows = await this.clientSource().planEditor.findMany({
      where: { planId },
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
    });

    return rows.map(toPlanEditor);
  }

  async delete(planId: string, userId: string): Promise<boolean> {
    const result = await this.clientSource().planEditor.deleteMany({
      where: { planId, userId },
    });

    return result.count > 0;
  }
}

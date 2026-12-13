import type { Publication } from '../domain/publication.js';

export interface PublicationRepository {
  findByPlanAndRevision(
    planId: string,
    revisionId: string,
  ): Promise<Publication | null>;

  /** Every publication of a group, oldest first. */
  findByGroupId(groupId: string): Promise<Publication[]>;

  create(publication: Publication): Promise<Publication>;
}

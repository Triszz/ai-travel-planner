import { ProblemDetailsException } from '../common/http/problem-details.exception.js';

export interface CreateGroupInput {
  name: string;
  totalBudgetVnd: number;
}

export interface UpdateGroupInput {
  totalBudgetVnd: number;
}

export function invalidBody(_detail: string): ProblemDetailsException {
  throw new Error('not implemented');
}

export function isGroupId(_value: string): boolean {
  throw new Error('not implemented');
}

export function isEmptyBody(_body: unknown): boolean {
  throw new Error('not implemented');
}

export function parseCreateGroupBody(_body: unknown): CreateGroupInput {
  throw new Error('not implemented');
}

export function parseUpdateGroupBody(_body: unknown): UpdateGroupInput {
  throw new Error('not implemented');
}

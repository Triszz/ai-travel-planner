import { ProblemDetailsException } from '../common/http/problem-details.exception.js';

const TITLES: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  404: 'Not Found',
  409: 'Conflict',
  412: 'Precondition Failed',
  422: 'Unprocessable Content',
  428: 'Precondition Required',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
};

/// Throws the RFC 9457 problem whose type is the kebab-case form of `code`.
export function shortlistProblem(
  status: number,
  code: string,
  detail: string,
  headers?: Record<string, string>,
): never {
  throw new ProblemDetailsException({
    status,
    type: code.toLowerCase().replaceAll('_', '-'),
    code,
    title: TITLES[status] ?? 'Error',
    detail,
    ...(headers !== undefined ? { headers } : {}),
  });
}

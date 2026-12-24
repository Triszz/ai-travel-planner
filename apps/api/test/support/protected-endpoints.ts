/**
 * Every endpoint that requires a bearer token.
 *
 * The authentication tests run against each entry. A commit that adds a
 * protected endpoint MUST add it here, so a missing `@UseGuards` shows up as a
 * failing test instead of an open endpoint.
 *
 * `path` must be a valid-looking path; the guard answers before any parameter
 * is checked, so the resource does not need to exist.
 */
export interface ProtectedEndpoint {
  name: string;
  method: 'get' | 'post' | 'patch' | 'put' | 'delete';
  path: string;
}

export const PROTECTED_ENDPOINTS: ProtectedEndpoint[] = [
  {
    name: 'POST /plans/:planId/save',
    method: 'post',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000/save',
  },
  { name: 'POST /plans', method: 'post', path: '/api/v1/plans' },
  {
    name: 'GET /plans/:planId',
    method: 'get',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'PATCH /plans/:planId',
    method: 'patch',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'GET /plans/:planId/editors',
    method: 'get',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000/editors',
  },
  {
    name: 'POST /plans/:planId/editors',
    method: 'post',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000/editors',
  },
  {
    name: 'DELETE /plans/:planId/editors/:userId',
    method: 'delete',
    path: '/api/v1/plans/550e8400-e29b-41d4-a716-446655440000/editors/550e8400-e29b-41d4-a716-446655440001',
  },
  {
    name: 'GET /groups/:groupId/publications',
    method: 'get',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000/publications',
  },
  { name: 'POST /groups', method: 'post', path: '/api/v1/groups' },
  { name: 'GET /groups', method: 'get', path: '/api/v1/groups' },
  {
    name: 'GET /groups/:groupId',
    method: 'get',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'PATCH /groups/:groupId',
    method: 'patch',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'PATCH /groups/:groupId/members/:userId/cap',
    method: 'patch',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000/members/550e8400-e29b-41d4-a716-446655440001/cap',
  },
  {
    name: 'POST /groups/:groupId/leave',
    method: 'post',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000/leave',
  },
  {
    name: 'POST /groups/:groupId/invites',
    method: 'post',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000/invites',
  },
  {
    name: 'DELETE /groups/:groupId/invites/:inviteId',
    method: 'delete',
    path: '/api/v1/groups/550e8400-e29b-41d4-a716-446655440000/invites/550e8400-e29b-41d4-a716-446655440001',
  },
  {
    name: 'POST /invites/:token/accept',
    method: 'post',
    path: '/api/v1/invites/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/accept',
  },
  {
    name: 'GET /observability/metrics',
    method: 'get',
    path: '/api/v1/observability/metrics',
  },
  {
    name: 'GET /observability/runs/:runId',
    method: 'get',
    path: '/api/v1/observability/runs/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'GET /observability/alerts',
    method: 'get',
    path: '/api/v1/observability/alerts',
  },
  {
    name: 'POST /problem-reports',
    method: 'post',
    path: '/api/v1/problem-reports',
  },
  {
    name: 'GET /problem-reports',
    method: 'get',
    path: '/api/v1/problem-reports',
  },
  {
    name: 'GET /problem-reports/:reportId/run-log',
    method: 'get',
    path: '/api/v1/problem-reports/550e8400-e29b-41d4-a716-446655440000/run-log',
  },
  {
    name: 'GET /me/check-ins',
    method: 'get',
    path: '/api/v1/me/check-ins',
  },
  {
    name: 'GET /me/check-ins/map',
    method: 'get',
    path: '/api/v1/me/check-ins/map',
  },
  {
    name: 'PUT /me/check-ins/:placeId',
    method: 'put',
    path: '/api/v1/me/check-ins/p001',
  },
  {
    name: 'DELETE /me/check-ins/:placeId',
    method: 'delete',
    path: '/api/v1/me/check-ins/p001',
  },
  {
    name: 'GET /me/reviews',
    method: 'get',
    path: '/api/v1/me/reviews',
  },
  {
    name: 'PUT /me/reviews/:placeId',
    method: 'put',
    path: '/api/v1/me/reviews/p001',
  },
  {
    name: 'DELETE /me/reviews/:placeId',
    method: 'delete',
    path: '/api/v1/me/reviews/p001',
  },
  {
    name: 'GET /places/:placeId/review-eligibility',
    method: 'get',
    path: '/api/v1/places/p001/review-eligibility',
  },
  {
    name: 'GET /me/capabilities',
    method: 'get',
    path: '/api/v1/me/capabilities',
  },
  { name: 'GET /posts', method: 'get', path: '/api/v1/posts' },
  {
    name: 'POST /posts/moments',
    method: 'post',
    path: '/api/v1/posts/moments',
  },
  {
    name: 'POST /posts/promotions',
    method: 'post',
    path: '/api/v1/posts/promotions',
  },
  { name: 'GET /posts/mine', method: 'get', path: '/api/v1/posts/mine' },
  { name: 'GET /posts/pending', method: 'get', path: '/api/v1/posts/pending' },
  {
    name: 'GET /posts/:postId',
    method: 'get',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'DELETE /posts/:postId',
    method: 'delete',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000',
  },
  {
    name: 'POST /posts/:postId/like',
    method: 'post',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/like',
  },
  {
    name: 'DELETE /posts/:postId/like',
    method: 'delete',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/like',
  },
  {
    name: 'GET /posts/:postId/comments',
    method: 'get',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/comments',
  },
  {
    name: 'POST /posts/:postId/comments',
    method: 'post',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/comments',
  },
  {
    name: 'DELETE /posts/:postId/comments/:commentId',
    method: 'delete',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/comments/550e8400-e29b-41d4-a716-446655440001',
  },
  {
    name: 'PUT /posts/:postId/decision',
    method: 'put',
    path: '/api/v1/posts/550e8400-e29b-41d4-a716-446655440000/decision',
  },
  { name: 'GET /companions/me', method: 'get', path: '/api/v1/companions/me' },
  {
    name: 'PUT /companions/me/opt-in',
    method: 'put',
    path: '/api/v1/companions/me/opt-in',
  },
  {
    name: 'DELETE /companions/me/opt-in',
    method: 'delete',
    path: '/api/v1/companions/me/opt-in',
  },
  {
    name: 'GET /companions/candidates',
    method: 'get',
    path: '/api/v1/companions/candidates',
  },
  {
    name: 'GET /companions/blocks',
    method: 'get',
    path: '/api/v1/companions/blocks',
  },
  {
    name: 'PUT /companions/blocks/:userId',
    method: 'put',
    path: '/api/v1/companions/blocks/550e8400-e29b-41d4-a716-446655440001',
  },
  {
    name: 'DELETE /companions/blocks/:userId',
    method: 'delete',
    path: '/api/v1/companions/blocks/550e8400-e29b-41d4-a716-446655440001',
  },
  {
    name: 'GET /companions/reports/mine',
    method: 'get',
    path: '/api/v1/companions/reports/mine',
  },
  {
    name: 'POST /companions/reports',
    method: 'post',
    path: '/api/v1/companions/reports',
  },
  {
    name: 'GET /companions/reports',
    method: 'get',
    path: '/api/v1/companions/reports',
  },
];

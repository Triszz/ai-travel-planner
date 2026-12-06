import type {
  AccessTokenIssuer,
  IssuedAccessToken,
} from './access-token-issuer.js';
import type { LoginInput, RegisterInput } from './auth.validation.js';
import type { PasswordHasher } from './password-hasher.js';
import type { UserRepository } from './users/user.repository.js';

export interface AuthServiceDependencies {
  users: UserRepository;
  hasher: PasswordHasher;
  issuer: AccessTokenIssuer;
}

export interface RegisterResult extends IssuedAccessToken {
  user: { id: string; displayName: string };
}

export class AuthService {
  constructor(private readonly dependencies: AuthServiceDependencies) {}

  async register(_input: RegisterInput): Promise<RegisterResult> {
    void this.dependencies;
    throw new Error('not implemented');
  }

  async login(_input: LoginInput): Promise<IssuedAccessToken> {
    void this.dependencies;
    throw new Error('not implemented');
  }
}

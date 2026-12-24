export interface ProvisioningSecret {
  check(secret: string | undefined): boolean;
}

/** Server-side provisioning secret verifier; no secret is ever stored in a response. */
export function createAccountSecretVerifier(
  configured: string | undefined,
): ProvisioningSecret {
  return {
    check(secret) {
      return (
        configured !== undefined &&
        configured.length > 0 &&
        secret === configured
      );
    },
  };
}

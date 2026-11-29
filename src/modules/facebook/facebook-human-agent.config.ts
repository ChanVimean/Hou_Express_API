const BOOLEAN_VALUES = new Set(['true', 'false']);

export type FacebookHumanAgentSettings = {
  enabled: boolean;
  accessVerified: boolean;
};

export function assertFacebookHumanAgentEnv(env: Record<string, unknown>) {
  assertOptionalBoolean(env.FACEBOOK_HUMAN_AGENT_ENABLED, 'FACEBOOK_HUMAN_AGENT_ENABLED');
  assertOptionalBoolean(
    env.FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED,
    'FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED',
  );
  return env;
}

/**
 * The enable flag turns the feature on for local testing. It does not prove
 * that Meta has approved Human Agent. Production also requires the operator
 * to set FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED=true after App Review.
 */
export function readFacebookHumanAgentSettings(
  env: Record<string, unknown>,
  nodeEnv: string | undefined,
): FacebookHumanAgentSettings {
  const enabled = env.FACEBOOK_HUMAN_AGENT_ENABLED === 'true';
  const attested = env.FACEBOOK_HUMAN_AGENT_ACCESS_VERIFIED === 'true';
  const accessVerified = nodeEnv === 'production' ? attested : enabled;
  return { enabled, accessVerified: enabled && accessVerified };
}

function assertOptionalBoolean(value: unknown, name: string) {
  if (value === undefined || value === '') return;
  if (typeof value === 'string' && BOOLEAN_VALUES.has(value)) return;
  throw new Error(`${name} must be true or false`);
}

import { jwtVerify } from 'jose';

/** What omni-core checks on an omni-flows token. */
export async function verifyToken(token: string, secret: string, audience = 'omni-core') {
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    algorithms: ['HS256'],
    issuer: 'omni-flows',
    audience,
  });
  return payload;
}

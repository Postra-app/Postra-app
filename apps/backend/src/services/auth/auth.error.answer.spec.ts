import { authErrorAnswer } from './auth.error.answer';

const prismaError = (code: string, constraint = '') =>
  Object.assign(
    new Error(`Invalid \`create()\` invocation in /app/x.js:368 ${constraint}`),
    { name: 'PrismaClientKnownRequestError', code }
  );

describe('what the sign-in and sign-up forms are told', () => {
  it('our own message, as it is', () => {
    expect(authErrorAnswer(new Error('Email already exists'))).toBe(
      'Email already exists'
    );
  });

  it('an address taken at the same moment is a taken address', () => {
    for (const constraint of [
      'User_email_providerName_key',
      'User_emailNormalized_providerName_key',
    ]) {
      expect(authErrorAnswer(prismaError('P2002', constraint))).toBe(
        'Email already exists'
      );
    }
  });

  it('another clash is not about the address', () => {
    const clash = prismaError('P2002', 'UserOrganization_userId_organizationId_key');
    expect(() => authErrorAnswer(clash)).toThrow(clash);
  });

  it('any other database error is not an answer', () => {
    const down = prismaError('P1001');
    expect(() => authErrorAnswer(down)).toThrow(down);
  });
});

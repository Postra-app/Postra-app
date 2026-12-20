/**
 * What the sign-in and sign-up forms are told when a request fails. Our own
 * messages go to the person as they are. An error of the database does not:
 * its text carries file paths and code. It goes on to the exception filter,
 * which reports it and answers 500.
 */
export const authErrorAnswer = (e: any): string => {
  // Two sign-ups with one address at the same moment: the other came first.
  // Only the address: a membership or a connected sign-in can clash too.
  if (e?.code === 'P2002' && /User_email/.test(e.message || '')) {
    return 'Email already exists';
  }
  if (/^PrismaClient/.test(e?.name || '')) throw e;
  return e?.message;
};

/** The answer a handler gives a request that is not what it takes. */
export const badRequest = (message: string): Response =>
  new Response(message, { status: 400 });

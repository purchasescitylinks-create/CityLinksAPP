import { NextFunction, Response } from 'express';
import { NotPossible } from '../services/notPossible';
import { AuthenticatedRequest } from './auth';

/** Answers what the function returns, or why it is not possible. Anything else goes to the error handler of the server. */
export const answer = (run: (req: AuthenticatedRequest) => Promise<object>, status = 200) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    res.status(status).json(await run(req));
  } catch (err) {
    if (!(err instanceof NotPossible)) return next(err);
    res.status(err.status).json({ error: err.message });
  }
};

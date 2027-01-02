import { Request, Response, NextFunction } from 'express';
import { prisma } from '../lib/prisma';
import { readToken } from '../lib/token';
import { allowAttempt, TOO_MANY } from './limit';

export interface SignedInUser {
  id: string;
  role: string;
  email: string;
  fullName: string | null;
  phone: string | null;
}

export interface AuthenticatedRequest extends Request {
  user?: SignedInUser;
}

const bearer = (req: Request) => req.headers['authorization']?.split(' ')[1];

// The role comes from the database: the one inside a token is as old as the sign-in.
export async function findUser(token: string): Promise<SignedInUser | null> {
  const session = readToken(token);
  if (!session) return null;
  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { id: true, role: true, email: true, fullName: true, phone: true, passwordChangedAt: true },
  });
  if (!user) return null;
  const { passwordChangedAt, ...rest } = user;
  if (passwordChangedAt && session.issuedAt < passwordChangedAt) return null;
  return rest;
}

export const authenticateToken = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const token = bearer(req);
  if (!token) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }
  const user = await findUser(token);
  if (!user) {
    return res.status(403).json({ error: 'Session expired or invalid token. Please log in again.' });
  }
  req.user = user;
  // For every change without a lower limit of its own. A shop that types in its stock or a cart that is filled stays far below.
  if (req.method !== 'GET' && !(await allowAttempt(`write:${user.id}`, 600, 10))) return res.status(429).json({ error: TOO_MANY });
  next();
};

export const optionalAuthToken = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  const token = bearer(req);
  const user = token ? await findUser(token) : null;
  if (user) req.user = user;
  next();
};

export const isAdmin = (user?: { role: string }): boolean =>
  user?.role === 'SUPER_ADMIN' || user?.role === 'DEVELOPER';

/** Use after authenticateToken. */
export const requireAdmin = (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  if (!isAdmin(req.user)) {
    return res.status(403).json({ error: 'Only administrators can do this.' });
  }
  next();
};

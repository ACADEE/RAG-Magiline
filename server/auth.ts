import fs from 'fs';
import path from 'path';
import type { NextFunction, Request, Response } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

interface FirebaseAppletConfig {
  projectId: string;
}

const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
const firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8')) as FirebaseAppletConfig;

const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });

const adminAuth = getAuth(adminApp);

export interface AuthenticatedRequest extends Request {
  uid: string;
  userEmail: string;
}

export function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 128 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

export function sanitizeFileName(rawName: string): string {
  const base = path.basename(rawName || 'document.pdf').replace(/[\u0000-\u001f\u007f]/g, '');
  const trimmed = base.trim() || 'document.pdf';
  return trimmed.slice(0, 240);
}

export function safeResolvePath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('PATH_TRAVERSAL_BLOCKED');
  }
  return resolvedTarget;
}

export async function requireAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({
      code: 'UNAUTHENTICATED',
      message: 'Authentification Google requise pour accéder à cette ressource.',
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      code: 'UNAUTHENTICATED',
      message: 'Jeton d’authentification manquant.',
    });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({
        code: 'EMAIL_NOT_VERIFIED',
        message: 'Votre adresse e-mail Google doit être vérifiée.',
      });
      return;
    }
    const authReq = req as AuthenticatedRequest;
    authReq.uid = decoded.uid;
    authReq.userEmail = decoded.email || '';
    next();
  } catch {
    res.status(401).json({
      code: 'INVALID_TOKEN',
      message: 'Session expirée ou invalide. Veuillez vous reconnecter.',
    });
  }
}
